// What the two HTTP providers share: fetch with a stall timeout, error mapping and an SSE parser.
import { repairJson } from "../agent/args.ts";
import { ProviderError, type Block, type Message } from "./types.ts";

const MAX_EVENT = 4 * 1024 * 1024;
const STALL_TIMEOUT_MS = 120_000;

export interface SseMessage {
  event?: string;
  data: string;
}

export interface PostOptions {
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
  secret?: string;
  stallMs?: number;
}

export function redact(text: string, secret?: string): string {
  return secret ? text.split(secret).join("[skjult]".includes(secret) ? "…" : "[skjult]") : text;
}

// Only a suffix that could still complete the key has to wait for the next delta.
export class StreamingRedactor {
  private pending = "";
  private readonly secret: string;
  private readonly mask: string;

  constructor(secret?: string) {
    this.secret = secret && secret.length >= 8 ? secret : "";
    this.mask = this.secret && "[skjult]".includes(this.secret) ? "…" : "[skjult]";
  }

  push(delta: string): string {
    if (!this.secret) return delta;
    const text = this.pending + delta;
    let cursor = 0;
    let output = "";
    for (let match = text.indexOf(this.secret); match !== -1; match = text.indexOf(this.secret, cursor)) {
      output += text.slice(cursor, match) + this.mask;
      cursor = match + this.secret.length;
    }
    const earliest = Math.max(cursor, text.length - this.secret.length + 1);
    let hold = text.indexOf(this.secret[0], earliest);
    while (hold !== -1 && !this.secret.startsWith(text.slice(hold))) hold = text.indexOf(this.secret[0], hold + 1);
    const end = hold < 0 ? text.length : hold;
    this.pending = text.slice(end);
    return output + text.slice(cursor, end);
  }

  flush(): string {
    const text = this.pending;
    this.pending = "";
    return text;
  }
}

export function tokens(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(value))) : 0;
}

// Coalesce tiny network chunks so the limit bounds allocated memory as well as payload bytes.
class BoundedBytes {
  private buffer = Buffer.alloc(0);
  size = 0;

  append(bytes: Uint8Array, limit: number, description: string): void {
    const next = this.size + bytes.length;
    if (next > limit) throw new ProviderError(`${description} overskrider grensen på ${limit} byte.`);
    if (next > this.buffer.length) {
      const grown = Buffer.allocUnsafe(Math.min(limit, Math.max(next, 256, this.buffer.length * 2)));
      this.buffer.copy(grown, 0, 0, this.size);
      this.buffer = grown;
    }
    this.buffer.set(bytes, this.size);
    this.size = next;
  }

  take(decoder?: TextDecoder): string {
    const text = decoder ? decoder.decode(this.buffer.subarray(0, this.size)) : this.buffer.toString("utf8", 0, this.size);
    this.size = 0;
    return text;
  }
}

async function readBounded(res: Response, limit: number, truncate = false): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const body = new BoundedBytes();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return body.take();
      body.append(truncate ? value.subarray(0, limit - body.size) : value, limit, "Svaret fra leverandøren");
      if (truncate && body.size === limit) return body.take();
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function reflectsKey(text: string | undefined, key?: string): boolean {
  return !!(key && text && (text === key || (key.length >= 8 && text.includes(key))));
}

// Check decoded argument strings as well as their JSON representation. Escaped
// quotes and backslashes in a credential need not appear literally on the wire.
export function inputReflectsKey(input: unknown, key?: string): boolean {
  if (!key) return false;
  const pending = [input];
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === "string" && reflectsKey(value, key)) return true;
    if (value && typeof value === "object") {
      for (const [name, child] of Object.entries(value)) {
        if (reflectsKey(name, key)) return true;
        pending.push(child);
      }
    }
  }
  return false;
}

export function redactModelValue(text: string, key?: string): string {
  return reflectsKey(text, key) ? redact(text, key) : text;
}

export function normalizeProviderBaseUrl(value: unknown, defaultPath = ""): string {
  try {
    if (typeof value !== "string" || value.length > 2_048) throw new Error();
    const input = value.trim();
    if (!/^https?:\/\/[^/]/i.test(input) || /[?#\\\x00-\x20\x7f]/.test(input)) throw new Error();
    const url = new URL(input);
    if (!url.hostname || input.slice(input.indexOf("://") + 3).split("/", 1)[0].includes("@")) throw new Error();
    const pathname = url.pathname.replace(/\/+$/, "");
    return url.origin + (pathname || defaultPath);
  } catch {
    throw new ProviderError("Skriv en http- eller https-adresse uten brukernavn, passord, spørring eller fragment.");
  }
}

// Maps a non-2xx response to a ProviderError, with the provider's own message when it has one.
export async function errorFromResponse(res: Response, secret?: string): Promise<ProviderError> {
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    return new ProviderError("Leverandøren videresender forespørselen. Skriv den endelige API-adressen.", { status: res.status });
  }
  const body = await readBounded(res, 64 * 1024, true).catch(() => "");
  let message = body;
  try {
    const parsed = JSON.parse(body);
    message = parsed?.error?.message ?? parsed?.message ?? message;
  } catch {
    // Not JSON, keep the raw text.
  }
  const detail = redact(String(message || res.statusText), secret);
  return new ProviderError(`HTTP ${res.status}: ${detail.slice(0, 500)}`, {
    status: res.status,
    retryable: res.status === 408 || res.status === 429 || res.status >= 500,
    retryAfterMs: retryDelay(res.headers.get("retry-after")?.trim()),
  });
}

const SHORT_DAY = "(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)";
const LONG_DAY = "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)";
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)";
const TIME = "(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]";
const IMF_FIXDATE = new RegExp(`^${SHORT_DAY}, [0-9]{2} ${MONTH} [0-9]{4} ${TIME} GMT$`);
const RFC850_DATE = new RegExp(`^${LONG_DAY}, ([0-9]{2})-(${MONTH})-([0-9]{2}) (${TIME}) GMT$`);
const ASCTIME_DATE = new RegExp(`^${SHORT_DAY} ${MONTH} (?:[0-9]{2}| [0-9]) ${TIME} [0-9]{4}$`);

function retryDelay(value?: string): number | undefined {
  if (!value) return undefined;
  let delay: number;
  if (/^[0-9]+(?:\.[0-9]+)?$/.test(value)) {
    delay = Number(value) * 1000;
  } else {
    const now = Date.now();
    const obsolete = RFC850_DATE.exec(value);
    if (obsolete) {
      const [, day, month, shortYear, time] = obsolete;
      const cutoff = new Date(now);
      cutoff.setUTCFullYear(cutoff.getUTCFullYear() + 50);
      let year = Math.floor(cutoff.getUTCFullYear() / 100) * 100 + Number(shortYear);
      if (Date.parse(`${day} ${month} ${year} ${time} GMT`) > +cutoff) year -= 100;
      value = `${day} ${month} ${year} ${time} GMT`;
    } else if (ASCTIME_DATE.test(value)) {
      value += " GMT";
    } else if (!IMF_FIXDATE.test(value)) {
      return undefined;
    }
    delay = Date.parse(value) - now;
  }
  return Number.isFinite(delay) && delay > 0 ? delay : undefined;
}

// POST that yields server-sent events. Fails with a retryable error if the stream stalls.
export async function* postSse(url: string, options: PostOptions): AsyncGenerator<SseMessage> {
  const stall = new AbortController();
  const stallMs = options.stallMs ?? STALL_TIMEOUT_MS;
  let timer = setTimeout(() => stall.abort(), stallMs);
  const signal = AbortSignal.any([options.signal, stall.signal]);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream", ...options.headers },
        body: JSON.stringify(options.body),
        signal,
        redirect: "manual",
      });
    } catch (err) {
      if (options.signal.aborted) throw err;
      throw new ProviderError(redact(`Fikk ikke kontakt med leverandøren: ${connectionMessage(err)}`, options.secret), { retryable: true });
    }
    if (!res.ok) throw await errorFromResponse(res, options.secret);
    if (!res.body) throw new ProviderError("Svaret manglet innhold");

    reader = res.body.getReader();
    const lineBuffer = new BoundedBytes();
    let firstLineDecoder: TextDecoder | undefined = new TextDecoder("utf-8");
    let eventBytes = 0;
    let skipLF = false;
    let data: string[] = [];
    let event: string | undefined;
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        if (options.signal.aborted) throw err;
        const reason = stall.signal.aborted ? "Strømmen stoppet opp" : `Strømmen ble brutt: ${connectionMessage(err)}`;
        throw new ProviderError(redact(reason, options.secret), { retryable: true });
      }
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(), stallMs);
      const bytes = chunk.value ?? new Uint8Array();
      let start = 0;
      for (let i = 0; i <= bytes.length; i++) {
        const end = i === bytes.length;
        if (!end && skipLF) {
          skipLF = false;
          if (bytes[i] === 10) { start = i + 1; continue; }
        }
        if (!end && bytes[i] !== 10 && bytes[i] !== 13) continue;
        if (i > start) lineBuffer.append(bytes.subarray(start, i), MAX_EVENT, "En linje i leverandørstrømmen");
        if (end && !chunk.done) break;
        const lineBytes = lineBuffer.size;
        const line = lineBuffer.take(firstLineDecoder);
        firstLineDecoder = undefined;
        if (!line) {
          if (data.length) yield { event, data: data.join("\n") };
          data = [];
          event = undefined;
          eventBytes = 0;
        } else if (!line.startsWith(":")) {
          eventBytes += lineBytes + 1;
          if (eventBytes > MAX_EVENT) throw new ProviderError("En hendelse i leverandørstrømmen overskrider størrelsesgrensen.");
          const colon = line.indexOf(":");
          const field = colon === -1 ? line : line.slice(0, colon);
          const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
          if (field === "data") data.push(value);
          else if (field === "event") event = value;
        }
        skipLF = bytes[i] === 13;
        start = i + 1;
      }
      if (chunk.done) {
        if (data.length) yield { event, data: data.join("\n") };
        return;
      }
    }
  } finally {
    clearTimeout(timer);
    await reader?.cancel().catch(() => {});
  }
}

function connectionMessage(err: unknown): string {
  const cause = (err as { cause?: { code?: string; message?: string } }).cause;
  return cause?.code ?? cause?.message ?? (err as Error).message;
}

export async function getJson(url: string, headers: Record<string, string>, signal: AbortSignal, secret?: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json", ...headers }, signal, redirect: "manual" });
  } catch (err) {
    throw new ProviderError(redact(`Fikk ikke kontakt: ${connectionMessage(err)}`, secret));
  }
  if (!res.ok) throw await errorFromResponse(res, secret);
  try {
    return JSON.parse(await readBounded(res, 16 * 1024 * 1024));
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError(signal.aborted ? "Serveren brukte for lang tid på å svare." : "Leverandøren sendte ikke en gyldig JSON-modelliste.");
  }
}

export function parseToolInput(raw: string): { input: unknown; parseError?: string } {
  if (raw.trim() === "") return { input: {} };
  try {
    const input = JSON.parse(raw);
    if (input !== null && typeof input === "object" && !Array.isArray(input)) return { input };
  } catch {
    // Repaired below, if it is one of the usual mistakes.
  }
  const repaired = repairJson(raw);
  if (repaired) return { input: repaired };
  const shown = raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
  return { input: {}, parseError: `Verktøyargumentene var ikke gyldig JSON. Send dem på nytt som ett JSON-objekt med doble anførselstegn. Du sendte: ${shown}` };
}

// Consecutive messages with the same role are merged, so all tool results of a step go back
// together and providers that demand alternating roles are satisfied.
export function mergeRoles<T extends { role: string; content: unknown[] }>(messages: T[]): T[] {
  const merged: T[] = [];
  for (const message of messages) {
    if (!message.content.length) continue;
    const last = merged.at(-1);
    if (last?.role === message.role) last.content = [...last.content, ...message.content];
    else merged.push({ ...message });
  }
  return merged;
}

export function withoutToolHistory(messages: Message[]): Message[] {
  return messages.map(({ role, content }) => ({
    role,
    content: content.flatMap((block): Block[] => {
      if (block.type === "text" || block.type === "image") return [block];
      if (block.type === "tool_result" && block.content) return [{ type: "text", text: `Earlier tool output:\n${block.content}` }];
      return [];
    }),
  }));
}
