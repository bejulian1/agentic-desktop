import { JsonLinesStdio, type StdioProcessOptions } from "../../rpc/jsonrpc-stdio.ts";
import type { DriverPrompt } from "../types.ts";

export type PiRecord = Record<string, unknown>;

export function record(value: unknown): PiRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as PiRecord : undefined;
}

export interface PiModel {
  provider: string;
  id: string;
  name: string;
}

export function model(value: unknown): PiModel | undefined {
  const data = record(value);
  if (typeof data?.provider !== "string" || typeof data.id !== "string" || !data.provider || !data.id) return;
  return { provider: data.provider, id: data.id, name: typeof data.name === "string" ? data.name : data.id };
}

function promptFields({ text, images }: DriverPrompt) {
  // Runner has already incorporated text attachments into text.
  return {
    message: text,
    ...(images?.length && { images: images.map(({ image }) => ({ type: "image", data: image.base64, mimeType: image.mime })) }),
  };
}

interface Pending {
  command: string;
  settle(error?: unknown, data?: unknown): void;
  setWaiting?(waiting: boolean): void;
}

export class PiRpcClient {
  private readonly stdio: JsonLinesStdio;
  private nextId = 1;
  private readonly pending = new Map<string, Pending>();
  private waitingForExtension = false;

  constructor(options: Omit<StdioProcessOptions, "onClose"> & { onEvent: (event: PiRecord) => void; timeoutMs?: number }) {
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.stdio = new JsonLinesStdio({
      ...options,
      onMessage: (value) => {
        const message = record(value);
        if (!message || typeof message.type !== "string") return;
        if (message.type !== "response") {
          options.onEvent(message);
          return;
        }
        if (typeof message.id !== "string" && typeof message.id !== "number") return;
        const pending = this.pending.get(String(message.id));
        if (!pending || (message.command !== undefined && message.command !== pending.command)) return;
        if (message.success === true) pending.settle(undefined, message.data);
        else if (message.success === false) {
          const detail = typeof message.error === "string" ? `: ${message.error}` : "";
          pending.settle(new Error(`Pi ${pending.command} failed${detail}`));
        }
      },
      onClose: (error) => {
        for (const pending of this.pending.values()) pending.settle(error);
      },
    });
  }

  private readonly timeoutMs: number;
  get signal(): AbortSignal { return this.stdio.signal; }
  get pid(): number | undefined { return this.stdio.pid; }
  start(): Promise<void> { return this.stdio.start(); }
  close(): Promise<void> { return this.stdio.close(); }
  stderrTail(): string { return this.stdio.tail(); }

  private async command(type: string, fields: PiRecord, signal?: AbortSignal, timeoutMs = this.timeoutMs): Promise<unknown> {
    this.signal.throwIfAborted();
    signal?.throwIfAborted();
    const id = String(this.nextId++);
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (error?: unknown, data?: unknown) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error !== undefined) reject(error);
        else resolve(data);
      };
      const onAbort = () => settle(signal!.reason);
      const setWaiting = (waiting: boolean) => {
        clearTimeout(timer);
        timer = waiting ? undefined : setTimeout(() => settle(new Error(`Pi ${type} timed out`)), timeoutMs);
      };
      // An extension can ask the user a question before these commands send their response.
      // steer and follow_up run Pi's input handlers, which may open a dialog too.
      const canWait = type === "prompt" || type === "steer" || type === "follow_up" || type === "set_model" || type === "compact";
      this.pending.set(id, { command: type, settle, setWaiting: canWait ? setWaiting : undefined });
      setWaiting(canWait && this.waitingForExtension);
      signal?.addEventListener("abort", onAbort, { once: true });
      void this.stdio.send({ ...fields, type, id }).catch(settle);
    });
  }

  async getState(signal?: AbortSignal) {
    const data = record(await this.command("get_state", {}, signal));
    if (!data) throw new Error("Pi returned an invalid session state");
    return data;
  }

  async getAvailableModels(signal?: AbortSignal): Promise<PiModel[]> {
    const data = record(await this.command("get_available_models", {}, signal));
    if (!Array.isArray(data?.models)) throw new Error("Pi returned an invalid model list");
    return data.models.map(model).filter((item): item is PiModel => !!item);
  }

  async getCommands(signal?: AbortSignal): Promise<unknown[]> {
    const data = record(await this.command("get_commands", {}, signal));
    if (!Array.isArray(data?.commands)) throw new Error("Pi returned an invalid command list");
    return data.commands;
  }

  async getSessionStats(signal?: AbortSignal): Promise<PiRecord | undefined> {
    return record(await this.command("get_session_stats", {}, signal));
  }

  setModel(provider: string, modelId: string, signal?: AbortSignal) {
    return this.command("set_model", { provider, modelId }, signal);
  }

  setThinkingLevel(level: string, signal?: AbortSignal) {
    return this.command("set_thinking_level", { level }, signal);
  }

  prompt(prompt: DriverPrompt, signal?: AbortSignal) {
    return this.command("prompt", promptFields(prompt), signal);
  }

  steer(prompt: DriverPrompt, signal?: AbortSignal) {
    return this.command("steer", promptFields(prompt), signal);
  }

  followUp(prompt: DriverPrompt, signal?: AbortSignal) {
    return this.command("follow_up", promptFields(prompt), signal);
  }

  abort(signal?: AbortSignal) {
    return this.command("abort", {}, signal);
  }

  /** Removes steering and follow-up messages Pi has queued but not delivered. */
  clearQueue(signal?: AbortSignal) {
    return this.command("clear_queue", {}, signal);
  }

  compact(customInstructions?: string, signal?: AbortSignal) {
    return this.command("compact", customInstructions ? { customInstructions } : {}, signal, 120_000);
  }

  respondToExtension(id: string, response: PiRecord): Promise<void> {
    return this.stdio.send({ ...response, type: "extension_ui_response", id });
  }

  setExtensionWaiting(waiting: boolean): void {
    if (this.waitingForExtension === waiting) return;
    this.waitingForExtension = waiting;
    for (const pending of this.pending.values()) pending.setWaiting?.(waiting);
  }
}
