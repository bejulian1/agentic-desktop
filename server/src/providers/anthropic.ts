// Anthropic Messages API over raw fetch, sharing the SSE parser with the OpenAI provider so the
// app needs no SDK per vendor. Thinking blocks are passed back unchanged, with their signatures.
import { getJson, inputReflectsKey, mergeRoles, normalizeProviderBaseUrl, parseToolInput, postSse, redact, redactModelValue, reflectsKey, StreamingRedactor, tokens, withoutToolHistory } from "./http.ts";
import { canReplay, type Provenance, ProviderError, type Block, type Message, type Provider, type ProviderRequest, type StopReason, type StreamPart } from "./types.ts";
import type { WebSource } from "../../../shared/protocol.ts";

export interface AnthropicOptions {
  provenance?: Provenance;
  baseUrl?: string;
  apiKey?: string;
  stallMs?: number;
}

const API_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 64_000;

export function toAnthropicMessages(messages: Message[], target?: Provenance): unknown[] {
  const merged = mergeRoles(messages.map((m) => ({ role: m.role, content: m.content.flatMap(block => toAnthropicBlock(block, target)) as any[] })));
  // Tool results must come first in a user message.
  for (const message of merged) {
    if (message.role === "user") message.content.sort((a, b) => Number(b.type === "tool_result") - Number(a.type === "tool_result"));
  }
  const lastBlock = merged.at(-1)?.content.at(-1);
  if (lastBlock) lastBlock.cache_control = { type: "ephemeral" };
  return merged;
}

function toAnthropicBlock(block: Block, target?: Provenance): unknown[] {
  if (block.type !== "tool_use" && "provenance" in block && !canReplay(block.provenance, target)) return [];
  switch (block.type) {
    case "text":
      return block.text ? [{ type: "text", text: block.text }] : [];
    case "thinking":
      // Without a signature it was cut off mid-stream, and the API would refuse it.
      return block.signature ? [{ type: "thinking", thinking: block.text, signature: block.signature }] : [];
    case "redacted_thinking":
      return [{ type: "redacted_thinking", data: block.data }];
    case "tool_use":
      return [{ type: "tool_use", id: block.id, name: block.name, input: block.input ?? {} }];
    case "image":
      return [{ type: "image", source: { type: "base64", media_type: block.image.mime, data: block.image.base64 } }];
    case "provider":
      return block.provider === "anthropic" ? [block.data] : [];
    case "tool_result":
      return [{
        type: "tool_result",
        tool_use_id: block.toolUseId,
        is_error: block.isError ?? false,
        content: block.image
          ? [{ type: "text", text: block.content }, { type: "image", source: { type: "base64", media_type: block.image.mime, data: block.image.base64 } }]
          : block.content,
      }];
  }
}

function mapStopReason(reason: string | undefined): StopReason {
  if (reason === "tool_use") return "tool_use";
  if (reason === "max_tokens") return "max_tokens";
  if (reason === "refusal") return "refusal";
  if (reason === "pause_turn") return "pause";
  return "end";
}

// Round 13 (SPEC 27.2): Anthropic's own web search, a tool that runs on their side.
const WEB_SEARCH_TOOL = { type: "web_search_20250305", name: "web_search", max_uses: 5 };

function webResults(block: any): { sources: WebSource[]; error?: string } {
  if (!Array.isArray(block?.content)) {
    return { sources: [], error: `Nettsøket feilet${block?.content?.error_code ? ` (${block.content.error_code})` : ""}` };
  }
  const sources = block.content
    .filter((r: any) => r?.type === "web_search_result" && typeof r.url === "string")
    .map((r: any): WebSource => ({ title: String(r.title || r.url).slice(0, 160), url: r.url }));
  return { sources };
}

export function createAnthropicProvider(options: AnthropicOptions): Provider {
  const baseUrl = normalizeProviderBaseUrl(options.baseUrl || "https://api.anthropic.com");
  const headers = (): Record<string, string> => {
    if (!options.apiKey) throw new ProviderError("Mangler API-nøkkel for Anthropic");
    return { "x-api-key": options.apiKey, "anthropic-version": API_VERSION };
  };

  async function* stream(request: ProviderRequest): AsyncGenerator<StreamPart> {
    const { model } = request;
    const messages = model.supportsTools === false ? withoutToolHistory(request.messages) : request.messages;
    const body = {
      model: model.model,
      max_tokens: model.maxOutputTokens ?? DEFAULT_MAX_TOKENS,
      stream: true,
      ...(request.system ? { system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }] } : {}),
      messages: toAnthropicMessages(messages, options.provenance),
      ...(request.tools.length || request.webSearch
        ? { tools: [...request.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })), ...(request.webSearch ? [WEB_SEARCH_TOOL] : [])] }
        : {}),
      // effort "none" (round 9, Ingen in the slider): no thinking, and no effort sent.
      ...(model.thinking === false || model.effort === "none" ? {} : { thinking: { type: "adaptive", display: "summarized" } }),
      ...(model.effort && model.effort !== "none" ? { output_config: { effort: model.effort } } : {}),
    };

    const blocks = new Map<number, { type: string; id?: string; name?: string; json: string; input?: unknown; raw?: unknown }>();
    const content = new StreamingRedactor(options.apiKey);
    const thinking = new StreamingRedactor(options.apiKey);
    let signature = "";
    function* flushThinking(): Generator<StreamPart> {
      const thought = thinking.flush();
      if (thought) yield { type: "thinking", text: thought };
      if (signature && !reflectsKey(signature, options.apiKey)) yield { type: "thinking_signature", signature };
      signature = "";
    }
    function* flushText(): Generator<StreamPart> {
      const text = content.flush();
      if (text) yield { type: "text", text };
    }
    const safe = (value: string) => redactModelValue(value, options.apiKey);
    // Recursively redact reflected strings in opaque search results before storing them for replay.
    const clean = (value: unknown): unknown => {
      if (typeof value === "string") return safe(value);
      if (Array.isArray(value)) return value.map(clean);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [safe(k), clean(v)]));
      return value;
    };
    let inputTokens = 0;
    let cachedInputTokens = 0;
    let outputTokens = 0;
    let stopReason: string | undefined;
    let stopDetail: string | undefined;
    let finished = false;

    for await (const message of postSse(`${baseUrl}/v1/messages`, {
      headers: headers(),
      body,
      signal: request.signal,
      secret: options.apiKey,
      stallMs: options.stallMs,
    })) {
      let event: any;
      try {
        event = JSON.parse(message.data);
      } catch {
        continue;
      }
      switch (event.type) {
        case "message_start": {
          const u = event.message?.usage ?? {};
          cachedInputTokens = tokens(u.cache_read_input_tokens);
          // input_tokens excludes the cached part here, while Usage.inputTokens includes it.
          inputTokens = tokens(tokens(u.input_tokens) + cachedInputTokens + tokens(u.cache_creation_input_tokens));
          outputTokens = tokens(u.output_tokens);
          break;
        }
        case "content_block_start": {
          const block = event.content_block;
          // Adjacent text blocks can contain different parts of the same credential.
          if (block.type !== "text") yield* flushText();
          blocks.set(event.index, { type: block.type, id: block.id, name: block.name, input: block.input, json: "", ...(block.type === "web_search_tool_result" ? { raw: clean(block) } : {}) });
          if (block.type === "redacted_thinking" && !reflectsKey(block.data, options.apiKey)) yield { type: "redacted_thinking", data: block.data };
          if (block.type === "text" && block.text) {
            const text = content.push(block.text);
            if (text) yield { type: "text", text };
          }
          if (block.type === "thinking" && block.thinking) {
            const text = thinking.push(block.thinking);
            if (text) yield { type: "thinking", text };
          }
          break;
        }
        case "content_block_delta": {
          const delta = event.delta;
          if (delta.type === "text_delta") {
            const text = content.push(delta.text);
            if (text) yield { type: "text", text };
          } else if (delta.type === "thinking_delta") {
            const text = thinking.push(delta.thinking);
            if (text) yield { type: "thinking", text };
          } else if (delta.type === "signature_delta") signature += delta.signature;
          else if (delta.type === "input_json_delta") {
            const block = blocks.get(event.index);
            if (block) block.json += delta.partial_json;
          }
          break;
        }
        case "content_block_stop": {
          const block = blocks.get(event.index);
          blocks.delete(event.index);
          if (block?.type === "thinking") {
            yield* flushThinking();
          } else if (block?.type === "tool_use") {
            const { input, parseError } = parseToolInput(block.json || JSON.stringify(block.input ?? {}));
            if ([block.id, block.name, block.json].some(value => reflectsKey(value, options.apiKey)) || inputReflectsKey(input, options.apiKey)) {
              throw new ProviderError("Leverandøren returnerte API-nøkkelen i et verktøykall. Kallet ble avvist.");
            }
            yield { type: "tool_call", id: block.id!, name: block.name!, input, parseError };
          } else if (block?.type === "server_tool_use") {
            const { input } = parseToolInput(block.json || JSON.stringify(block.input ?? {}));
            yield { type: "provider_block", provider: "anthropic", data: clean({ type: "server_tool_use", id: block.id, name: block.name, input }) };
            if (block.name === "web_search") yield { type: "web_search", id: safe(block.id!), query: safe(String((input as any)?.query ?? "")) };
          } else if (block?.type === "web_search_tool_result") {
            const raw = block.raw as any;
            yield { type: "provider_block", provider: "anthropic", data: raw };
            yield { type: "web_results", id: String(raw.tool_use_id), ...webResults(raw) };
          }
          break;
        }
        case "message_delta": {
          stopReason = event.delta?.stop_reason ?? stopReason;
          stopDetail = event.delta?.stop_details?.explanation ?? stopDetail;
          outputTokens = tokens(event.usage?.output_tokens ?? outputTokens);
          break;
        }
        case "message_stop":
          finished = true;
          break;
        case "error": {
          const type: string = event.error?.type ?? "";
          throw new ProviderError(redact(String(event.error?.message ?? "Feil fra Anthropic"), options.apiKey), {
            retryable: type === "overloaded_error" || type === "rate_limit_error" || type === "api_error",
          });
        }
      }
      if (finished) break;
    }
    if (!finished) throw new ProviderError("Strømmen ble brutt før svaret var ferdig", { retryable: true });
    yield* flushThinking();
    yield* flushText();
    yield { type: "usage", inputTokens, outputTokens, cachedInputTokens };
    yield { type: "stop", reason: mapStopReason(stopReason), detail: stopDetail && safe(stopDetail) };
  }

  return {
    stream,
    async test(signal) {
      const list = await getJson(`${baseUrl}/v1/models?limit=1`, headers(), signal, options.apiKey);
      if (!list || typeof list !== "object" || !("data" in list) || !Array.isArray(list.data)) throw new ProviderError("Leverandøren sendte ikke en gyldig JSON-modelliste.");
      return { ok: true, message: "Tilkoblingen virker" };
    },
  };
}
