import type { AcpTerminal } from "./terminal.ts";

const TAIL_BYTES = 64 * 1024;
const RETAINED_TERMINALS = 10;
const RETENTION_MS = 2 * 60_000;

class TerminalTail {
  private bytes?: Buffer;
  private end = 0;
  private length = 0;
  private trailingSurrogate = "";

  append(text: string): void {
    if (!text) return;
    text = this.trailingSurrogate + text;
    const last = text.charCodeAt(text.length - 1);
    // The redaction stream can split a Unicode character between its returned strings.
    this.trailingSurrogate = last >= 0xd800 && last <= 0xdbff ? text.slice(-1) : "";
    if (this.trailingSurrogate) text = text.slice(0, -1);
    const chunk = Buffer.from(text);
    const bytes = this.bytes ??= Buffer.allocUnsafe(TAIL_BYTES);
    if (chunk.length >= TAIL_BYTES) {
      chunk.copy(bytes, 0, chunk.length - TAIL_BYTES);
      this.end = 0;
      this.length = TAIL_BYTES;
      return;
    }
    const first = Math.min(chunk.length, TAIL_BYTES - this.end);
    chunk.copy(bytes, this.end, 0, first);
    chunk.copy(bytes, 0, first);
    this.end = (this.end + chunk.length) % TAIL_BYTES;
    this.length = Math.min(TAIL_BYTES, this.length + chunk.length);
  }

  text(): string {
    if (!this.bytes) return "";
    const start = (this.end + TAIL_BYTES - this.length) % TAIL_BYTES;
    const right = this.bytes.subarray(start, start + this.length);
    const tail = right.length === this.length ? right : Buffer.concat([right, this.bytes.subarray(0, this.end)]);
    let offset = 0;
    while (offset < tail.length && (tail[offset] & 0xc0) === 0x80) offset++;
    return tail.toString("utf8", offset);
  }
}

interface TrackedAgentTerminal {
  id: string;
  threadId: string;
  command: string;
  cwd: string;
  startedAt: number;
  exited: boolean;
  exitCode: number | null;
  signal: string | null;
  tail: TerminalTail;
  stop?: () => void;
  unsubscribe?: () => void;
  expire?: NodeJS.Timeout;
}

export class AgentTerminalHub {
  private readonly threads = new Map<string, Map<string, TrackedAgentTerminal>>();

  register(threadId: string, terminal: AcpTerminal, redact = (text: string) => text,
    redactOutput: (text: string, end?: boolean) => string = redact): void {
    const { id, command, args, cwd, startedAt } = terminal.metadata;
    const entries = this.threads.get(threadId) ?? new Map<string, TrackedAgentTerminal>();
    if (entries.has(id)) return;
    const entry: TrackedAgentTerminal = {
      id, threadId, command: redact([command, ...args].join(" ")), cwd: redact(cwd), startedAt,
      exited: false, exitCode: null, signal: null, tail: new TerminalTail(), stop: () => terminal.stop(),
    };
    entries.set(id, entry);
    this.threads.set(threadId, entries);
    const offData = terminal.onData((chunk) => entry.tail.append(redactOutput(chunk)));
    const offExit = terminal.onExit(({ exitCode, signal }) => {
      entry.tail.append(redactOutput("", true));
      Object.assign(entry, { exited: true, exitCode, signal, stop: undefined, unsubscribe: undefined });
      entry.expire = setTimeout(() => this.remove(entry), RETENTION_MS).unref();
      this.trim(entries);
    });
    if (!entry.exited) entry.unsubscribe = () => { offData(); offExit(); };
    this.trim(entries);
  }

  list(threadId: string) {
    return Array.from(this.threads.get(threadId)?.values() ?? []).reverse()
      .map(({ id, command, cwd, startedAt, exited, exitCode, tail }) => ({ id, command, cwd, startedAt, exited, exitCode, tail: tail.text() }));
  }

  kill(threadId: string, terminalId: string): boolean {
    const entry = this.threads.get(threadId)?.get(terminalId);
    entry?.stop?.();
    return entry !== undefined;
  }

  clear(threadId: string): void {
    for (const entry of this.threads.get(threadId)?.values() ?? []) this.remove(entry);
  }

  private trim(entries: Map<string, TrackedAgentTerminal>): void {
    for (const entry of entries.values()) {
      if (entries.size <= RETAINED_TERMINALS) break;
      if (entry.exited) this.remove(entry);
    }
  }

  private remove(entry: TrackedAgentTerminal): void {
    entry.unsubscribe?.();
    clearTimeout(entry.expire);
    const entries = this.threads.get(entry.threadId);
    entries?.delete(entry.id);
    if (!entries?.size) this.threads.delete(entry.threadId);
  }
}

export const agentTerminalHub = new AgentTerminalHub();
