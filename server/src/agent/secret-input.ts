import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MAX_SECRET_FIELD_LENGTH, type SecretFieldSpec, type SecretRequest } from "../../../shared/protocol.ts";
import { secretSetupUrl } from "../../../shared/secret-url.ts";
import { HttpError } from "../errors.ts";
import { RunRedaction } from "./redact.ts";
import type { Tool } from "./tools.ts";

const MAX_FIELDS = 6;
const FIELD_NAME = /^[a-zA-Z0-9_-]{1,40}$/;
const HINT = 'Read only inside the command that needs the value, for example "$(cat <file>)" or by redirecting the file to stdin. Do not print, echo, or read the contents into the conversation.';

type SecretResult = { ok: true; file: string; hint: string } | { ok: true; files: Record<string, string>; hint: string } | { ok: false; cancelled: true };
export const SECRET_CANCELLED = { ok: false, cancelled: true } as const;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function promptText(value: unknown, name: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim()) || value.length > max) throw new HttpError(400, `Ugyldig felt: ${name}.`);
  return value.trim();
}

function secretFields(input: unknown): SecretFieldSpec[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_FIELDS) throw new HttpError(400, "Send 1–6 felt i fields.");
  const seen = new Set<string>();
  return input.map((field) => {
    if (!isObject(field) || typeof field.name !== "string" || !FIELD_NAME.test(field.name) || seen.has(field.name)) {
      throw new HttpError(400, "Bruk et unikt feltnavn med 1–40 bokstaver, tall, bindestreker eller understreker.");
    }
    if (field.secret !== undefined && typeof field.secret !== "boolean") throw new HttpError(400, "secret må være true eller false.");
    seen.add(field.name);
    return {
      name: field.name,
      label: promptText(field.label, "label", 160),
      ...(field.placeholder !== undefined ? { placeholder: promptText(field.placeholder, "placeholder", 300, true) } : {}),
      ...(field.secret !== undefined ? { secret: field.secret } : {}),
    };
  });
}

function secretRequest(threadId: string, input: unknown): SecretRequest {
  if (!isObject(input)) throw new HttpError(400, "Forventer et objekt for request_secret.");
  const url = input.url === undefined ? undefined : secretSetupUrl(promptText(input.url, "url", 2048));
  if (input.url !== undefined && !url) throw new HttpError(400, "Bruk en gyldig http- eller https-adresse.");
  return {
    id: randomUUID(),
    threadId,
    label: promptText(input.label, "label", 160),
    reason: promptText(input.reason, "reason", 2000),
    ...(input.placeholder !== undefined ? { placeholder: promptText(input.placeholder, "placeholder", 300, true) } : {}),
    ...(url ? { url } : {}),
    ...(input.fields !== undefined ? { fields: secretFields(input.fields) } : {}),
    createdAt: Date.now(),
  };
}

function privateDirectory(dir: string): boolean {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  return !!stat?.isDirectory() && (stat.mode & 0o777) === 0o700 && (!process.getuid || stat.uid === process.getuid());
}

function ensureSecretRoot(root: string): void {
  try { mkdirSync(root, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  if (!privateDirectory(root)) throw new Error("Utrygg mappe for private forespørsler.");
}

// Only the process holding the canonical data directory's lock may reclaim its run directories.
export function recoverSecretRoot(dataDir: string): string {
  const canonical = realpathSync(dataDir);
  const runtime = process.env.XDG_RUNTIME_DIR;
  let root = path.join(canonical, ".private-inputs");
  if (runtime && path.isAbsolute(runtime)) {
    try {
      if (privateDirectory(runtime)) {
        const scope = createHash("sha256").update(canonical).digest("hex");
        const candidate = path.join(runtime, `agentic-desktop-private-${scope}`);
        ensureSecretRoot(candidate);
        root = candidate;
      }
    } catch {
      // A runtime directory can disappear or be unavailable in a sandbox.
    }
  }
  ensureSecretRoot(root);
  for (const entry of readdirSync(root)) {
    if (/^run-[a-zA-Z0-9]{6}$/.test(entry)) rmSync(path.join(root, entry), { recursive: true, force: true });
  }
  return root;
}

// One private directory per run, created only when a user actually submits values.
export class RunSecrets {
  readonly redact = new RunRedaction();
  private dir?: string;

  private root: string;

  constructor(root: string) { this.root = root; }

  get directory(): string | undefined {
    return this.dir;
  }

  deliver(fields: SecretFieldSpec[], values: Record<string, string>): Record<string, string> {
    const created: Array<[string, string]> = [];
    try {
      ensureSecretRoot(this.root);
      if (this.dir && !privateDirectory(this.dir)) this.dir = undefined;
      this.dir ??= mkdtempSync(path.join(this.root, "run-")); // mkdtemp creates mode 0700
      for (const field of fields) {
        const file = path.join(this.dir, randomUUID());
        created.push([field.name, file]);
        writeFileSync(file, values[field.name], { mode: 0o600, flag: "wx" });
      }
    } catch {
      for (const [, file] of created) rmSync(file, { force: true });
      throw new HttpError(500, "Kunne ikke opprette de midlertidige filene.");
    }
    for (const field of fields) if (field.secret !== false) this.redact.add(values[field.name]);
    return Object.fromEntries(created);
  }

  cleanup(): boolean {
    if (!this.dir) return true;
    try {
      rmSync(this.dir, { recursive: true, force: true, maxRetries: 2 });
      this.dir = undefined;
      return true;
    } catch {
      return false;
    }
  }
}

interface Scope {
  threadId: string;
  signal: AbortSignal;
  assertCurrent: () => void;
  files: RunSecrets;
}

interface Pending {
  request: SecretRequest;
  scope: Scope;
  settle: (result: SecretResult) => void;
}

export class SecretInputs {
  private pending = new Map<string, Pending>();
  private changed: (requests: SecretRequest[], threadId: string) => void;

  constructor(changed: (requests: SecretRequest[], threadId: string) => void) {
    this.changed = changed;
  }

  snapshot(): SecretRequest[] {
    return [...this.pending.values()].map(({ request }) => request);
  }

  count(threadId: string): number {
    return [...this.pending.values()].filter(({ request }) => request.threadId === threadId).length;
  }

  cancel(threadId: string): void {
    for (const pending of this.pending.values()) if (pending.request.threadId === threadId) pending.settle(SECRET_CANCELLED);
  }

  ask(scope: Scope, input: unknown): Promise<SecretResult> {
    if (scope.signal.aborted) return Promise.resolve(SECRET_CANCELLED);
    scope.assertCurrent();
    const request = secretRequest(scope.threadId, input);
    return new Promise((resolve) => {
      const settle = (result: SecretResult) => {
        this.pending.delete(request.id);
        scope.signal.removeEventListener("abort", abort);
        resolve(result);
        this.changed(this.snapshot(), scope.threadId);
      };
      const abort = () => settle(SECRET_CANCELLED);
      this.pending.set(request.id, { request, scope, settle });
      scope.signal.addEventListener("abort", abort, { once: true });
      this.changed(this.snapshot(), scope.threadId);
    });
  }

  answer(threadId: string, id: string, body: unknown): void {
    const pending = this.pending.get(id);
    if (!pending || pending.request.threadId !== threadId) throw new HttpError(404, "Forespørselen venter ikke lenger i denne samtalen.");
    const { request, scope, settle } = pending;
    try {
      scope.signal.throwIfAborted();
      scope.assertCurrent();
    } catch {
      settle(SECRET_CANCELLED);
      throw new HttpError(409, "Samtalen er endret. Forespørselen er lukket.");
    }
    if (!isObject(body)) throw new HttpError(400, "Ugyldig svar.");
    if (body.cancelled === true && Object.keys(body).length === 1) return settle(SECRET_CANCELLED);
    const fields = request.fields ?? [{ name: "value", label: request.label }];
    const { values } = body;
    if (Object.keys(body).length !== 1 || !isObject(values) || Object.keys(values).length !== fields.length) throw new HttpError(400, "Send en verdi for hvert felt, eller avbryt.");
    const validated = Object.fromEntries(fields.map(({ name }) => {
      if (!Object.hasOwn(values, name)) throw new HttpError(400, "Ukjent feltnavn.");
      const value = values[name];
      if (typeof value !== "string" || !value.length || value.length > MAX_SECRET_FIELD_LENGTH || !value.isWellFormed()) {
        throw new HttpError(400, "En verdi mangler eller har ugyldig lengde eller format.");
      }
      return [name, value];
    }));
    const files = scope.files.deliver(fields, validated);
    settle(request.fields ? { ok: true, files, hint: HINT } : { ok: true, file: files.value, hint: HINT });
  }
}

export const requestSecretTool: Tool = {
  def: {
    name: "request_secret",
    description: "Privately request a credential that only the user can provide. The user can submit it or cancel. Values never enter the conversation. Returns temporary file paths for this run only. Use a path only inside the command that needs it. Respect cancellation.",
    parameters: {
      type: "object",
      properties: {
        label: { type: "string", maxLength: 160 },
        reason: { type: "string", maxLength: 2000 },
        placeholder: { type: "string", maxLength: 300 },
        url: { type: "string", description: "Optional HTTP(S) setup page", maxLength: 2048 },
        fields: {
          type: "array", minItems: 1, maxItems: MAX_FIELDS, items: {
            type: "object",
            properties: {
              name: { type: "string", pattern: FIELD_NAME.source },
              label: { type: "string", maxLength: 160 },
              placeholder: { type: "string", maxLength: 300 },
              secret: { type: "boolean", description: "Defaults to true. Use false for a visible field such as a username." },
            },
            required: ["name", "label"],
            additionalProperties: false,
          },
        },
      },
      required: ["label", "reason"],
      additionalProperties: false,
    },
  },
  kind: "read",
  can: "ask the user to supply credentials privately",
  summary: () => "Be om en hemmelig verdi",
  async run(input, ctx) {
    if (!ctx.requestSecret) return { text: "Private forespørsler er ikke tilgjengelige i denne kjøringen.", isError: true };
    return { text: JSON.stringify(await ctx.requestSecret(input)) };
  },
};
