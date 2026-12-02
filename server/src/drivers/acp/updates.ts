import { createHash } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  AcpDiff, AcpPlanEntry, AcpSessionMode, AcpSlashCommand, AcpToolDetail, AcpToolKind,
} from "../../../../shared/protocol.ts";
import type { AcpSessionPatch } from "../session-state.ts";
import type { DriverEventSink } from "../types.ts";
import { list, record } from "./callbacks.ts";
import { configSelections, selections, text, type AcpSession } from "./session-config.ts";

const DETAIL_LIMIT = 20;
const DIFF_TEXT_LIMIT = 65_536;
const OUTPUT_LIMIT = 16_000;
const OUTPUT_TRUNCATED = "[Tidligere utdata kuttet]\n";
const TOOL_KINDS: readonly AcpToolKind[] = [
  "read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other",
];
// Keep enough information to recognize a cumulative snapshot after dropping its leading text.
const outputPrefix = Symbol("ACP output prefix");

export interface AcpToolTrack extends AcpToolDetail {
  title: string;
  output: string;
  truncatedOutput: boolean;
  done: boolean;
}

type TrackedTool = AcpToolTrack & { [outputPrefix]?: { length: number; hash: string } };

export type ParsedUpdate =
  | { tag: "text" | "thinking"; text: string }
  | { tag: "tool.start"; id: string; name: `acp.${AcpToolKind}`; title: string; input: unknown; status: "pending" | "running" }
  | { tag: "tool.detail"; id: string; title?: string; detail: AcpToolDetail }
  | { tag: "tool.output"; id: string; text: string }
  | { tag: "tool.finish"; id: string; status: "done" | "error"; result?: string }
  | { tag: "plan"; entries: AcpPlanEntry[] | null }
  | { tag: "session"; patch: AcpSessionPatch }
  | { tag: "cost"; usd: number };

export interface AcpSessionMetadata {
  modes: AcpSession["modes"];
  configOptions?: AcpSession["configOptions"];
  metadata?: Pick<AcpSessionPatch, "commands" | "title" | "context">;
}

export interface AcpUpdateTarget {
  session: AcpSession & AcpSessionMetadata;
  sink: DriverEventSink;
  tools: Map<string, AcpToolTrack>;
  cwd: string;
  linkTerminal(terminalId: string, toolCallId: string): void;
  markOutput(): void;
}

export function contentText(value: unknown): string | undefined {
  const { type, text: content } = record(value);
  return type === "text" ? text(content) : undefined;
}

function normalizedPath(value: unknown, cwd: string): string | undefined {
  if (typeof value !== "string" || !value || value.includes("\0")) return undefined;
  const normalized = path.normalize(value);
  if (!path.isAbsolute(normalized)) return normalized.split(path.sep).join("/");
  const relative = path.relative(cwd, normalized);
  const inside = relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  return (inside ? relative || "." : normalized).split(path.sep).join("/");
}

function boundedDiffText(value: string): string {
  if (value.length <= DIFF_TEXT_LIMIT) return value;
  const last = value.charCodeAt(DIFF_TEXT_LIMIT - 1);
  return value.slice(0, last >= 0xD800 && last <= 0xDBFF ? DIFF_TEXT_LIMIT - 1 : DIFF_TEXT_LIMIT);
}

function cappedOutput(value: string): string {
  if (value.length <= OUTPUT_LIMIT) return value;
  const start = value.length - OUTPUT_LIMIT + OUTPUT_TRUNCATED.length;
  const first = value.charCodeAt(start);
  return OUTPUT_TRUNCATED + value.slice(first >= 0xDC00 && first <= 0xDFFF ? start + 1 : start);
}

function outputHash(value: string): string {
  return createHash("sha256").update(value, "utf16le").digest("hex");
}

function toolDetail(change: Record<string, unknown>, previous: AcpToolTrack | undefined, cwd: string): AcpToolDetail {
  const kind = change.kind === undefined ? previous?.kind ?? "other"
    : TOOL_KINDS.find((kind) => kind === change.kind) ?? "other";
  const input = record(change.rawInput);
  const rawOutput = record(change.rawOutput);
  const locations = new Map(previous?.locations.map((location) => [`${location.path}:${location.line ?? ""}`, location]));
  const terminalIds = new Set(previous?.terminalIds);
  const diffs: AcpDiff[] = [];
  const addLocation = (value: unknown, line?: unknown) => {
    if (locations.size >= DETAIL_LIMIT) return;
    const file = normalizedPath(value, cwd);
    if (file === undefined) return;
    const lineNumber = Number.isSafeInteger(line) && typeof line === "number" && line >= 0 ? line : undefined;
    locations.set(`${file}:${lineNumber ?? ""}`, { path: file, ...(lineNumber !== undefined && { line: lineNumber }) });
  };
  for (const location of list(change.locations)) {
    const { path: file, line } = record(location);
    addLocation(file, line);
  }
  for (const value of list(change.content)) {
    const block = record(value);
    if (block.type === "diff") {
      addLocation(block.path);
      if (diffs.length >= DETAIL_LIMIT) continue;
      const file = normalizedPath(block.path, cwd);
      const oldText = block.oldText == null ? null : text(block.oldText);
      const newText = text(block.newText);
      if (file === undefined || oldText === undefined || newText === undefined) continue;
      diffs.push({
        path: file, oldText: oldText === null ? null : boundedDiffText(oldText), newText: boundedDiffText(newText),
        ...((oldText !== null && oldText.length > DIFF_TEXT_LIMIT || newText.length > DIFF_TEXT_LIMIT) && { truncated: true }),
      });
    } else if (block.type === "terminal" && terminalIds.size < DETAIL_LIMIT) {
      const id = text(block.terminalId);
      if (id && id.length <= 4096 && !id.includes("\0")) terminalIds.add(id);
    }
  }
  for (const file of [input.path, input.file_path, input.filePath]) addLocation(file);

  const diffPaths = new Set(diffs.map((diff) => diff.path));
  const rawCommand = input.command;
  const command = (Array.isArray(rawCommand) && rawCommand.every((part) => typeof part === "string")
    ? rawCommand.join(" ") : text(rawCommand))?.slice(0, 2000) ?? previous?.command;
  const exitCode = [rawOutput.exitCode, record(change.exitStatus).exitCode, record(rawOutput.exitStatus).exitCode]
    .find((value): value is number | null => value === null || (typeof value === "number" && Number.isSafeInteger(value)));
  return {
    kind,
    locations: [...locations.values()],
    diffs: [...diffs, ...(previous?.diffs ?? []).filter((diff) => !diffPaths.has(diff.path))].slice(0, DETAIL_LIMIT),
    terminalIds: [...terminalIds],
    ...(command !== undefined && { command }),
    ...(exitCode !== undefined ? { exitCode } : previous?.exitCode !== undefined && { exitCode: previous.exitCode }),
  };
}

function toolOutput(change: Record<string, unknown>): string {
  const content = list(change.content).flatMap((value) => {
    const block = record(value);
    const line = block.type === "content" ? contentText(block.content) : undefined;
    return line ? [line] : [];
  }).join("\n");
  if (content) return content;
  const output = change.rawOutput;
  if (output == null) return "";
  const raw = record(output);
  const keys = Object.keys(raw);
  if (keys.length && keys.every((key) => key === "exitCode" || key === "exitStatus")) return "";
  try {
    return text(output) ?? text(raw.output) ?? JSON.stringify(output) ?? "";
  } catch {
    return "";
  }
}

function parseTool(
  change: Record<string, unknown>, tools: Map<string, AcpToolTrack>, cwd: string,
): { events: ParsedUpdate[]; track?: { id: string; tool: TrackedTool } } {
  const id = text(change.toolCallId);
  if (!id || id.length > 4096 || id.includes("\0")) return { events: [] };
  const previous: TrackedTool | undefined = tools.get(id);
  if (previous?.done) return { events: [] };

  const detail = toolDetail(change, previous, cwd);
  const title = text(change.title) ?? previous?.title ?? detail.kind;
  const events: ParsedUpdate[] = [];
  if (!previous) events.push({
    tag: "tool.start", id, name: `acp.${detail.kind}`, title, input: change.rawInput,
    status: change.status === "pending" ? "pending" : "running",
  });
  const titleChanged = previous !== undefined && title !== previous.title;
  if (!previous || titleChanged || Object.keys(detail).some((key) => {
    const field = key as keyof AcpToolDetail;
    return !isDeepStrictEqual(detail[field], previous[field]);
  })) {
    events.push({ tag: "tool.detail", id, ...(titleChanged && { title }), detail });
  }

  const output = toolOutput(change);
  const prefix = previous?.[outputPrefix];
  const offset = prefix
    ? (output.length >= prefix.length && outputHash(output.slice(0, prefix.length)) === prefix.hash ? prefix.length : 0)
    : (previous && !previous.truncatedOutput && output.startsWith(previous.output) ? previous.output.length : 0);
  const delta = output.slice(offset);
  if (delta) events.push({ tag: "tool.output", id, text: cappedOutput(delta) });
  const done = change.status === "completed" || change.status === "failed";
  const tool: TrackedTool = {
    ...detail, title, done,
    output: output ? cappedOutput(output) : previous?.output ?? "",
    truncatedOutput: output ? output.length > OUTPUT_LIMIT : previous?.truncatedOutput ?? false,
    [outputPrefix]: output
      ? (output.length > OUTPUT_LIMIT ? { length: output.length, hash: outputHash(output) } : undefined)
      : prefix,
  };
  if (done) events.push({
    tag: "tool.finish", id, status: change.status === "completed" ? "done" : "error",
    ...(tool.output && { result: tool.output }),
  });
  return { events, track: { id, tool } };
}

function modeOption(configOptions: unknown[]) {
  return configOptions.map(record).find((option) =>
    option.category === "mode" && (option.type === "select" || option.type === undefined) && typeof option.id === "string");
}

function modePatch(modes: AcpSessionMode[], current: unknown) {
  return { modes, currentModeId: text(current) ?? null };
}

function planEntries(value: unknown): AcpPlanEntry[] {
  return list(value).slice(0, 100).flatMap((value) => {
    const { content, status, priority } = record(value);
    if (typeof content !== "string") return [];
    return [{
      content: content.slice(0, 1000),
      status: status === "in_progress" || status === "completed" ? status : "pending",
      ...((priority === "high" || priority === "medium" || priority === "low") && { priority }),
    }];
  });
}

function commands(available: unknown): AcpSlashCommand[] {
  const commands: AcpSlashCommand[] = [];
  for (const value of list(available)) {
    const { name, description, input } = record(value);
    if (typeof name !== "string" || !/^[A-Za-z0-9][\w:.-]{0,63}$/.test(name)) continue;
    const hint = text(record(input).hint)?.slice(0, 200);
    commands.push({ name, description: text(description)?.slice(0, 300) ?? "", ...(hint !== undefined && { hint }), source: "agent" });
    if (commands.length === 128) break;
  }
  return commands;
}

function sessionPatch(change: Record<string, unknown>): AcpSessionPatch | undefined {
  switch (change.sessionUpdate) {
    case "available_commands_update":
      if (Array.isArray(change.availableCommands)) return { commands: commands(change.availableCommands) };
      break;
    case "current_mode_update":
      if (typeof change.currentModeId === "string") return { currentModeId: change.currentModeId };
      break;
    case "config_option_update": {
      const mode = modeOption(list(change.configOptions));
      if (mode) return modePatch(configSelections(mode), mode.currentValue);
      break;
    }
    case "session_info_update":
      if (typeof change.title === "string") return { title: change.title.slice(0, 200) };
      break;
    case "usage_update": {
      const { used, size } = change;
      if (typeof used === "number" && Number.isSafeInteger(used) && used >= 0 &&
          typeof size === "number" && Number.isSafeInteger(size) && size > 0) return { context: { used, size } };
      break;
    }
  }
}

function parseUpdate(update: unknown, tools: Map<string, AcpToolTrack>, cwd: string): ReturnType<typeof parseTool> {
  const change = record(update);
  switch (change.sessionUpdate) {
    case "tool_call":
    case "tool_call_update":
      return parseTool(change, tools, cwd);
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const content = contentText(change.content);
      return { events: content ? [{ tag: change.sessionUpdate === "agent_message_chunk" ? "text" : "thinking", text: content }] : [] };
    }
    case "plan":
      return { events: [{ tag: "plan", entries: planEntries(change.entries) }] };
    case "plan_removed":
      return { events: [{ tag: "plan", entries: null }] };
  }
  const patch = sessionPatch(change);
  const events: ParsedUpdate[] = patch ? [{ tag: "session", patch }] : [];
  if (change.sessionUpdate === "usage_update") {
    // OpenCode reports the session's running cost; a turn's cost is the difference.
    const { amount, currency } = record(change.cost);
    if (typeof amount === "number" && Number.isFinite(amount) && amount >= 0 && (currency === undefined || currency === "USD")) {
      events.push({ tag: "cost", usd: amount });
    }
  }
  return { events };
}

export function parseSessionUpdate(update: unknown, tools: Map<string, AcpToolTrack>, cwd: string): ParsedUpdate[] {
  return parseUpdate(update, tools, cwd).events;
}

function applySessionPatch(session: AcpSessionMetadata, patch: AcpSessionPatch): void {
  const { currentModeId, commands, title, context } = patch;
  if (currentModeId !== undefined) {
    session.modes.currentModeId = currentModeId;
    const mode = modeOption(session.configOptions ?? []);
    if (mode && mode.currentValue !== currentModeId) {
      session.configOptions = session.configOptions?.map((option) => option === mode ? { ...mode, currentValue: currentModeId } : option);
    }
  }
  if (commands !== undefined || title !== undefined || context !== undefined) {
    session.metadata = {
      ...session.metadata, ...(commands !== undefined && { commands }),
      ...(title !== undefined && { title }), ...(context !== undefined && { context }),
    };
  }
}

export function applyReplaySessionUpdate(
  session: AcpSessionMetadata, update: unknown, onSessionState?: (patch: AcpSessionPatch) => void,
): boolean {
  const change = record(update);
  const configured = applyConfigOptions(session, change);
  const patch = sessionPatch(change);
  if (patch) {
    applySessionPatch(session, patch);
    onSessionState?.(patch);
  }
  return configured || patch !== undefined;
}

function applyConfigOptions(session: AcpSessionMetadata, change: Record<string, unknown>): boolean {
  if (change.sessionUpdate !== "config_option_update" || !Array.isArray(change.configOptions)) return false;
  session.configOptions = change.configOptions;
  return true;
}

export function restoreReplaySession(session: AcpSession & AcpSessionMetadata, replay: AcpSessionMetadata): void {
  if (replay.configOptions !== undefined) session.configOptions = replay.configOptions;
  const currentModeId = replay.modes.currentModeId;
  applySessionPatch(session, { ...replay.metadata,
    ...((typeof currentModeId === "string" || currentModeId === null) && { currentModeId }),
  });
}

export function sessionUpdateState(session: AcpSession & AcpSessionMetadata): AcpSessionPatch {
  const option = modeOption(session.configOptions);
  return {
    title: session.metadata?.title,
    commands: session.metadata?.commands ?? [],
    context: session.metadata?.context ?? null,
    ...modePatch(option ? configSelections(option) : selections(session.modes.availableModes, "id"),
      option?.currentValue ?? session.modes.currentModeId),
  };
}

export function applySessionUpdate(target: AcpUpdateTarget, update: unknown): void {
  const change = record(update);
  const { sink, session, tools } = target;
  const { events, track } = parseUpdate(change, tools, target.cwd);
  const previousTerminals = track && tools.get(track.id)?.terminalIds;
  if (track) tools.set(track.id, track.tool);
  applyConfigOptions(session, change);
  for (const event of events) {
    switch (event.tag) {
      case "text":
        target.markOutput();
        sink.onTextDelta(event.text);
        break;
      case "thinking":
        target.markOutput();
        sink.onThinkingDelta(event.text);
        break;
      case "tool.start":
        target.markOutput();
        sink.onToolStart({ id: event.id, name: event.name, summary: event.title, input: event.input, status: event.status });
        break;
      case "tool.detail":
        for (const terminalId of event.detail.terminalIds) {
          if (!previousTerminals?.includes(terminalId)) target.linkTerminal(terminalId, event.id);
        }
        sink.onToolDetail?.(event.id, event.detail, event.title);
        break;
      case "tool.output":
        sink.onToolOutput(event.id, event.text);
        break;
      case "tool.finish":
        sink.onToolFinish({ id: event.id, status: event.status, result: event.result });
        break;
      case "plan":
        if (sink.onPlanEntries) sink.onPlanEntries(event.entries);
        else sink.onPlanUpdate(event.entries?.length
          ? event.entries.map((entry) => `- [${entry.status === "completed" ? "x" : " "}] ${entry.content}`).join("\n") : null);
        break;
      case "session":
        applySessionPatch(session, event.patch);
        sink.onSessionState?.(event.patch);
        break;
      case "cost":
        session.costUsd = event.usd;
        break;
    }
  }
}
