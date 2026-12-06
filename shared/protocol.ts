import type {UiModsState} from "./ui-mods.ts";
import type { HookEvent, HookOutcome, HooksState } from "./hooks.ts";
import type { McpState } from "./mcp.ts";
import type { UserAnswer, UserInputCloseReason, UserQuestion } from "./user-input.ts";
import type { AcpPlanEntry, AcpToolDetail, ApprovalPreview, DriverFailure } from "./acp-session.ts";
import type { CustomGitHostConfig, DetectedGitHost, LinkedPr } from "./git-hosts.ts";
export type * from "./acp-session.ts";
export type * from "./repo-groups.ts";
export type * from "./git-hosts.ts";
// Contract between server and web. Change it here first, then on both sides.

export type Mode = "chat" | "code";
export type ThemeSetting = "light" | "dark" | "system";
// Round 8 (agent G): a colour theme on top of light/dark. Each one has a light and a dark variant,
// so Lys, Mørk and System still choose which. "standard" is the app's own palette.
// v1.2.0: Ocean, Rosa, Skog, Glød and Iris join them. The ids of the older ones never change.
export const THEME_PRESETS = ["standard", "ocean", "rosa", "skog", "glod", "iris", "kontrast", "varm", "kald", "fjord", "solbleket"] as const;
export type ThemePreset = (typeof THEME_PRESETS)[number];
export const CHAT_WIDTHS = ["compact", "comfortable", "wide"] as const;
export type ChatWidth = (typeof CHAT_WIDTHS)[number];
export const UI_CONTRASTS = [85, 90, 95, 100, 105, 110, 115] as const;
export type PermissionMode = "ask" | "accept-edits" | "full";
// A saved "Tillat alltid" (Innstillinger → Tillatelser). projectId "local" is Denne datamaskinen.
// command: one exact command line; prefix: simple commands starting with these words; tool: a tool
// by name, "browser_*" for every browser tool.
export interface AllowRule { projectId: string; kind: "command" | "prefix" | "tool"; value: string; label: string }
export type ProviderKind = "openai-compatible" | "anthropic" | "mock";
export type LocalProviderKind = "ollama" | "lmstudio" | "openai-compatible";
export const DEFAULT_LOCAL_CONTEXT_WINDOW = 4_096;
export type ToolStatus = "pending" | "awaiting-approval" | "running" | "done" | "error" | "denied" | "cancelled";
export type RunStatus = "running" | "done" | "stopped" | "error" | "interrupted";
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max"; // none: no thinking (round 9)

export interface SummaryTurnChanges {
  turnId: string;
  files: ChangedFile[];
  reverted: boolean;
}

export interface QueueSnapshot {
  seq: number;
  items: Array<{ messageId: string; text: string; from?: ThreadRef; attachments?: Attachment[]; steer: boolean; editable: boolean; steerable?: boolean }>;
}

// OpenRouter accepts its own reasoning object; other compatible servers retain the conservative scale.
export function isOpenRouter(baseUrl?: string): boolean {
  try { return new URL(baseUrl ?? "").hostname === "openrouter.ai"; } catch { return false; }
}
export const EFFORT_STEPS: ReasoningEffort[] = ["none", "low", "medium", "high", "xhigh", "max"];
export function effortSteps(kind: ProviderKind | undefined, model?: Pick<ModelConfig, "thinking">, baseUrl?: string): ReasoningEffort[] {
  if (kind === "anthropic") return model?.thinking === false ? EFFORT_STEPS.filter((step) => step !== "none") : EFFORT_STEPS;
  if (kind === "mock") return EFFORT_STEPS;
  if (kind === "openai-compatible" && isOpenRouter(baseUrl)) return EFFORT_STEPS.filter((step) => step !== "none");
  if (kind === "openai-compatible") return ["low", "medium", "high"];
  return [];
}

// Words are separated by whitespace, consistently in the editor and on the server.
export const MAX_CHAT_WORDS = 10_000;
export const MAX_CHAT_FIELD = 200_000; // secondary bound for unusually long words and pasted data
export const countChatWords = (text: string): number => text.match(/\S+/gu)?.length ?? 0;
export function truncateChatField(text: string): string {
  const bounded = text.slice(0, MAX_CHAT_FIELD);
  let words = 0;
  for (const match of bounded.matchAll(/\S+/gu)) {
    if (++words > MAX_CHAT_WORDS) return bounded.slice(0, match.index).trimEnd();
  }
  return bounded;
}

export interface BuildInfo {
  name: "Agentic Desktop";
  version: string;
  build: number;
  builtAt: string;
  signature: "Code Pro";
}

export interface DrawerTerminal {
  terminalId: string;
  shell: string;
  cwd: string;
  exited: boolean;
}

/** Project.fallbackModelId: no fallback model for this project, even when Settings names one. */
export const NO_FALLBACK_MODEL = "none";
export const DIRECT_API_FALLBACK_ENGINE = "direct";
/** The six ACP agents shown first; the other built-in agents follow them. */
export const PRIMARY_ACP_DRIVER_IDS = ["acp:claude-code", "acp:codex", "acp:gemini", "acp:opencode", "acp:cursor", "acp:copilot"] as const;

export interface Project {
  id: string;
  name: string;
  path: string;
  permissionMode: PermissionMode;
  createdAt: number;
  lastUsedAt: number;
  color: string | null; // id from PROJECT_COLORS
  icon: string | null; // id from PROJECT_ICONS, or emoji:…, mono:… or file:… (see isProjectIcon)
  defaultModelId: string | null; // for new threads in the project
  fallbackModelId?: string | null; // null/undefined = inherit global, "none" = disabled for project, else model id
  defaultAcpEngineId?: string | null; // default external ACP/Pi driver id for new ACP threads in this project
  defaultAcpModelId?: string | null; // default model id for defaultAcpEngineId in this project
  fallbackAcpEngineId?: string | null; // null/undefined = inherit global, "none" = disabled, "direct" = Direct API fallback, else ACP/Pi driver id
  pinned: boolean; // shown under Festede prosjekter in the sidebar
  agentBrowserAccess?: boolean | null; // null/unset follows Settings.agentBrowserAccess
  folderMissing?: boolean; // round 9: the folder is gone or moved; set only when true, checked on every read
  // v1.3.0, Innstillinger → Prosjekter (T3 Code parity). The server always sends these four.
  archived?: boolean; // hidden from the sidebar and project pickers; threads and files are kept
  defaultReasoningEffort?: ReasoningEffort | null; // effort for new threads; null follows Settings.defaultReasoningEffort
  defaultWorkspaceMode?: WorkspaceMode; // where a new thread starts, default "local"
  actions?: ProjectAction[]; // commands run in the project's terminal, from Tråddetaljer or a shortcut
  scripts?: ProjectScript[];
  scriptsTrustHash?: string;
}

export const PROJECT_SCRIPT_ICONS = ["play", "test", "lint", "build", "configure", "debug"] as const;
export type ProjectScriptIcon = typeof PROJECT_SCRIPT_ICONS[number];

export interface ProjectScript {
  id: string;
  name: string;
  command: string;
  icon: ProjectScriptIcon;
  async?: boolean;
  autoOpenPreview?: boolean;
  previewUrl?: string;
  runOnWorktreeCreate?: boolean;
  runOnSettle?: boolean;
  stopOnSettle?: boolean;
  source?: "project" | "repo";
}

export interface ProjectScriptRunState {
  projectId: string;
  scriptId: string;
  name?: string;
  status: "idle" | "running" | "done" | "error";
  terminalId?: string;
  startedAt?: number;
  exitCode?: number | null;
  previewUrl?: string;
}

export interface ProjectScriptsSnapshot {
  scripts: ProjectScript[];
  repo: { hash: string; trusted: boolean } | { error: string } | null;
  runs: ProjectScriptRunState[];
  suggestions: ProjectScript[];
}

export type UpdateTargetKind = "app" | "acp" | "pi" | "cli";

export interface UpdateAsset {
  name: string;
  url: string;
  size?: number;
  sha256?: string;
}

export const UPDATE_LOG_LIMIT = 200;

export interface UpdateItemStatus {
  id: string;
  kind: UpdateTargetKind;
  name: string;
  installedVersion: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  status: "idle" | "checking" | "up-to-date" | "available" | "updating" | "skipped" | "error";
  releaseUrl?: string;
  releaseNotes?: string;
  assets?: UpdateAsset[];
  checkedAt?: number;
  error?: string;
  reason?: string;
  logs?: string[];
  logSequence?: number;
  canAutoUpdate: boolean;
}

// v1.3.0: where a new thread in a project starts. local: in the project folder; worktree: the app
// asks for a branch and opens a new Git worktree first (GitWorkspace).
export type WorkspaceMode = "local" | "worktree";
export const WORKSPACE_MODES: WorkspaceMode[] = ["local", "worktree"];

// v1.3.0: a project script (T3 Code's Actions). Runs in a new terminal tab in the project's folder,
// never by the model. runOnWorktreeCreate: also run in a new worktree made from the project.
export interface ProjectAction {
  id: string;
  name: string;
  command: string;
  shortcut?: string; // like the app's shortcuts, "Mod+Shift+T"
  runOnWorktreeCreate?: boolean;
}
export const MAX_PROJECT_ACTIONS = 40;
export const MAX_ACTION_NAME = 60;
export const MAX_ACTION_COMMAND = 4000;
// Requires Mod or Alt so a Shift-only combo (like Shift+T) never hijacks typing capital letters.
export const ACTION_SHORTCUT = /^(Mod\+Alt\+|Mod\+Shift\+|Alt\+Shift\+|Mod\+Alt\+Shift\+|Mod\+|Alt\+)[^+\s]{1,12}$/;

// Checks a list of actions from a request. Returns the cleaned list, or a Norwegian error message.
export function cleanProjectActions(value: unknown): ProjectAction[] | string {
  if (!Array.isArray(value)) return "Handlingene må være en liste";
  if (value.length > MAX_PROJECT_ACTIONS) return `Høyst ${MAX_PROJECT_ACTIONS} handlinger`;
  const out: ProjectAction[] = [];
  const ids = new Set<string>();
  const shortcuts = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return "Ugyldig handling";
    const { id, name, command, shortcut, runOnWorktreeCreate } = item as Record<string, unknown>;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || ids.has(id)) return "Ugyldig id for handling";
    if (typeof name !== "string" || !name.trim() || name.trim().length > MAX_ACTION_NAME || /[\u0000-\u001f\u007f]/.test(name)) return `Navnet på handlingen må ha 1–${MAX_ACTION_NAME} tegn`;
    if (typeof command !== "string" || !command.trim() || command.length > MAX_ACTION_COMMAND || /\u0000/.test(command)) return `Kommandoen må ha 1–${MAX_ACTION_COMMAND} tegn`;
    if (shortcut !== undefined && shortcut !== null && shortcut !== "" && (typeof shortcut !== "string" || !ACTION_SHORTCUT.test(shortcut))) return "Ugyldig hurtigtast for handling";
    if (typeof shortcut === "string" && shortcut) {
      if (shortcuts.has(shortcut)) return "To handlinger har samme hurtigtast";
      shortcuts.add(shortcut);
    }
    if (runOnWorktreeCreate !== undefined && runOnWorktreeCreate !== null && typeof runOnWorktreeCreate !== "boolean") return "Ugyldig verdi for runOnWorktreeCreate";
    ids.add(id);
    out.push({
      id,
      name: name.trim(),
      command: command.replace(/\r\n/g, "\n").trim(),
      ...(typeof shortcut === "string" && shortcut ? { shortcut } : {}),
      ...(runOnWorktreeCreate === true ? { runOnWorktreeCreate: true } : {}),
    });
  }
  return out;
}

export interface GitWorkspaceState {
  repository: boolean;
  root: string;
  commonDir: string | null;
  branch: string | null;
  detached: boolean;
  hasCommits: boolean;
  dirty: boolean;
  branches: string[];
  worktrees: Array<{ path: string; branch: string | null; detached: boolean; locked: boolean; prunable: boolean }>;
  suggestedParent: string;
  message?: string;
  gitHost?: DetectedGitHost | null;
}

// Round 9 (SPEC 21.2): a project in Chat, to gather chats. It has no folder on disk, so it is not a
// Project at all: tools for files and commands only ever see Project, and never this.
export interface ChatProject {
  id: string;
  name: string;
  color: string | null; // id from PROJECT_COLORS
  icon: string | null; // id from CHAT_PROJECT_ICONS; previously saved legacy values stay readable
  pinned: boolean;
  instructions: string; // project-only instructions; never merged with global Chat personalisation
  memoryMode: ChatProjectMemoryMode;
  autoMemory: boolean; // capture explicitly requested notes after a turn; independent of global Chat
  createdAt: number;
  lastUsedAt: number;
}

export type ChatProjectMemoryMode = "project" | "shared";
export interface ChatProjectMemory { id: string; text: string }
export interface ChatProjectMemoryList { memoryMode: ChatProjectMemoryMode; items: ChatProjectMemory[] }

// Exactly fifteen choices for Chat. Existing saved legacy icons remain readable.
export const CHAT_PROJECT_ICONS = ["folder", "book", "school", "pencil", "brain", "spark", "globe", "plane", "chart", "palette", "music", "health", "leaf", "flask", "team"];

// Round 11 (SPEC 24.6): a named section in the sidebar, made with ⋯ → Ny seksjon. Threads are put in
// it by dragging or from the thread menu, and only threads of its own mode. Deleting it leaves the
// threads where they were before.
export interface SidebarSection {
  id: string;
  name: string;
  mode: Mode;
  position: number; // lower first
  createdAt: number;
}

export const PROJECT_COLORS: Array<{ id: string; label: string; value: string }> = [
  { id: "orange", label: "Oransje", value: "#c8663a" },
  { id: "red", label: "Rød", value: "#c2453d" },
  { id: "yellow", label: "Gul", value: "#b8860b" },
  { id: "green", label: "Grønn", value: "#3a8a5c" },
  { id: "teal", label: "Blågrønn", value: "#2f8a8a" },
  { id: "blue", label: "Blå", value: "#3b6fc4" },
  { id: "purple", label: "Lilla", value: "#8259b8" },
  { id: "gray", label: "Grå", value: "#7a766e" },
  // v1.2.0: ten more. The eight ids above never change; saved projects keep them.
  { id: "amber", label: "Rav", value: "#d4881c" },
  { id: "lime", label: "Lime", value: "#7aa32a" },
  { id: "emerald", label: "Smaragd", value: "#2f9e6e" },
  { id: "cyan", label: "Cyan", value: "#1f9cb8" },
  { id: "sky", label: "Himmelblå", value: "#3c93d8" },
  { id: "indigo", label: "Indigo", value: "#5560d0" },
  { id: "violet", label: "Fiolett", value: "#7a4fe0" },
  { id: "fuchsia", label: "Fuksia", value: "#c04ab8" },
  { id: "pink", label: "Rosa", value: "#d65a8f" },
  { id: "rose", label: "Rosenrød", value: "#d64a64" },
];

// v1.4.0: a project without a colour of its own still gets one, picked from its id so it stays the
// same everywhere and across restarts. Grey is left out; a user can still pick it on purpose.
export const AUTO_PROJECT_COLORS = PROJECT_COLORS.filter((c) => c.id !== "gray").map((c) => c.id);

export function defaultProjectColor(seed: string): string {
  // FNV-1a, 32 bit: small, stable and spreads short ids well.
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return AUTO_PROJECT_COLORS[hash % AUTO_PROJECT_COLORS.length];
}

// The colour a project is shown in: the one the user picked, else the automatic one for its id.
export function projectColorId(project: { color?: string | null; id?: string | null }): string | null {
  if (project.color && PROJECT_COLORS.some((c) => c.id === project.color)) return project.color;
  return project.id ? defaultProjectColor(project.id) : null;
}

export const PROJECT_ICONS = ["folder", "code", "globe", "terminal", "spark", "game", "branch", "team",
  // v0.5: the icon picker in Rediger prosjekt.
  "dollar", "book", "school", "pencil", "pen", "braces", "music", "cup", "brush", "palette", "health", "flower", "bag", "chart",
  "dumbbell", "notes", "scale", "planet", "plane", "wrench", "paw", "flask", "brain", "heart", "gift", "rocket", "camera", "home",
  "star", "bug", "database", "lock", "leaf", "puzzle", "cloud", "map"];

// A project icon is one of
//   an id from PROJECT_ICONS,
//   "emoji:" and one short emoji,
//   "mono:" and one to three letters or digits (a monogram badge, in the project's colour), or
//   "file:" and the name of an image the user uploaded for the project (POST /api/projects/:id/icon).
export const PROJECT_ICON_FILE_TYPES = ["png", "svg", "ico", "webp"] as const;
export const MAX_PROJECT_ICON_BYTES = 256 * 1024;
const PROJECT_ICON_FILE = /^file:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|svg|ico|webp)$/;
const PROJECT_MONOGRAM = /^[\p{L}\p{N}]{1,3}$/u;

export function isProjectMonogram(text: string): boolean {
  return PROJECT_MONOGRAM.test(text);
}

export function isProjectIconFile(icon: string): boolean {
  return PROJECT_ICON_FILE.test(icon);
}

export function isProjectIcon(icon: string): boolean {
  if (PROJECT_ICONS.includes(icon)) return true;
  if (icon.startsWith("mono:")) return isProjectMonogram(icon.slice(5));
  if (icon.startsWith("file:")) return isProjectIconFile(icon);
  const emoji = icon.startsWith("emoji:") ? icon.slice(6) : "";
  return emoji.length > 0 && emoji.length <= 16 && /^\p{Extended_Pictographic}/u.test(emoji) && !/[\s<>"'&]/.test(emoji);
}

// Up to three characters for a monogram badge, from a project's name: the first letters of its
// words ("Min Nettbutikk" is MN), or the first two letters of a single word ("Rakett" is RA).
export function suggestMonogram(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return "";
  const letters = words.length === 1 ? Array.from(words[0]).slice(0, 2) : words.slice(0, 3).map((word) => Array.from(word)[0]);
  return letters.join("").toLocaleUpperCase();
}

export interface ProjectConfig {
  global: GlobalConfig;
  project: { dir: string; agentsMd: string | null; settings: GlobalConfig["settings"]; settingsError?: string };
  effective: GlobalConfig["settings"];
  instructionFiles: string[]; // what the model reads, in order
}

export type WorkspaceKind = "api" | "acp";
export const ACP_LAYOUT_PREFIX = "acp:";
export type EngineKind = "direct" | "acp" | "pi";

export interface CustomAcpAgentConfig {
  id: string;
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  icon?: string;
}

export interface DriverCapabilities {
  streaming: boolean;
  thinking: boolean;
  planMode: boolean;
  steer: boolean;
  resumeSession: boolean;
  mcpForwarding: boolean;
  multiModel: boolean;
}

export type DriverAuthState = "ready" | "needs-auth" | "not-installed" | "error";

export interface DriverModelInfo {
  id: string;
  name: string;
  description?: string;
  reasoningSteps?: string[];
}

export interface DriverAvailability {
  id: string;
  kind: EngineKind;
  name: string;
  description?: string;
  installed: boolean;
  version?: string | null;
  authState: DriverAuthState;
  authHint?: string;
  command?: string;
  models: DriverModelInfo[];
  capabilities: DriverCapabilities;
  checkedAt: number;
  error?: string;
  /** The three setup steps of a built-in harness (Innstillinger → Agenter & motorer). */
  setup?: DriverSetupStatus;
}

export type DriverListing = Pick<DriverAvailability, "id" | "kind" | "name" | "description" | "capabilities"> & {
  availability: DriverAvailability | null;
  setup?: DriverSetupStatus;
};

export type DriverSetupStage = "cli" | "auth" | "ready";
export type DriverSetupStep = 1 | 2 | 3;
export type DriverSetupAuthState = "authenticated" | "configured" | "needs-auth" | "not-required" | "unknown";

export interface DriverSetupBinary {
  name: string;
  installed: boolean;
  version?: string | null;
  source?: "managed" | "path";
}

export interface DriverSetupStatus {
  /** Built-in harnesses have a fixed install and login plan; other agents only report their state. */
  guided: boolean;
  // canTerminalInstall: the app can run the install in its own terminal. False for a vendor's own
  // installer script, which is only shown for the user to copy and run.
  cli: { ok: boolean; binaries: DriverSetupBinary[]; installCommand: string; canManagedInstall: boolean; canTerminalInstall?: boolean; installing?: boolean; error?: string };
  auth: { state: DriverSetupAuthState; loginCommand: string; detail?: string; checkedAt?: number | null; error?: string };
  probe: { ok: boolean; checkedAt?: number | null; modelCount: number; version?: string | null; error?: string };
  /** The first step that has not passed; null when the agent is set up and activated. */
  nextStep: DriverSetupStep | null;
}

/** One turn's tokens as an external agent reported them, split the way API prices are. */
export interface DriverUsageDelta {
  modelId: string | null;
  modelProvider?: string;
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** 0 is a reported zero; null means the agent reported no cost. */
  reportedCostUsd: number | null;
  reportedCostKind?: "provider" | "cli-estimate";
}

export type ExternalUsageRange = "today" | "7d" | "30d" | "all";

export interface ExternalUsageTotals {
  totalTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  sessions: number;
  turns: number;
  messages: number;
  /** Standard text API prices for the priced tokens; null when no token could be priced. */
  apiEquivalentUsd: number | null;
  /** Share of the tokens with a known price, 0..1 (1 when there are no tokens). */
  pricedTokenShare: number;
  unpricedTokens: number;
  reportedCostUsd: number | null;
  reportedCostKind: "provider" | "cli-estimate" | "mixed" | null;
}

export interface ExternalUsageGroup extends ExternalUsageTotals {
  key: string;
  name: string;
}

export interface ExternalUsageReport {
  range: ExternalUsageRange;
  pricingVersion: string;
  summary: ExternalUsageTotals;
  byDriver: ExternalUsageGroup[];
  byModel: ExternalUsageGroup[];
}

export interface TurnCheckpoint {
  turnId: string;
  threadId: string;
  ref: string;
  createdAt: number;
  fileCount: number;
  summary?: string;
}

export interface Thread {
  /** Absent on older clients and equivalent to "direct". */
  engineId?: string;
  externalSessionId?: string | null;
  scheduleNotice?: boolean;
  promptHistoryReady?: boolean; // at least two earlier answered user turns; server-computed
  id: string;
  projectId: string | null;
  mode: Mode;
  title: string;
  modelId: string | null;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
  running: boolean;
  parentThreadId: string | null; // the thread that created this one
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  origin: "user" | "agent";
  permissionCap: PermissionMode | null; // never runs above this, set on agent-made threads
  pendingApprovals: number; // for the badge in the sidebar
  pendingQuestions?: number; // structured questions waiting for this thread
  // Per-thread choices made with /goal, /plan, /reasoning and /personality.
  goal: string | null;
  // How long the goal has run: goalElapsedMs plus now - goalResumedAt while not paused.
  goalSetAt: number | null;
  goalResumedAt: number | null; // start of the current running stretch, null while paused
  goalPausedAt: number | null;
  goalElapsedMs: number; // finished stretches
  chapters: Chapter[]; // messages pinned as chapters, in the timeline map and the pinned summary
  planMode: boolean; // read-only tools, and the model is asked for a plan
  plan: string | null; // the last answer given in plan mode
  reasoning: ReasoningEffort | null; // overrides the model's effort
  personality: string | null; // id from PERSONALITIES in Kode, from CHAT_PERSONALITIES in Chat; null follows the default
  lastStatus: RunStatus | null; // how the last run ended, for the sidebar
  pinned?: boolean; // shown under Festet in the sidebar
  snoozedUntil?: number | null;
  linkedPr?: LinkedPr | null;
  temporary?: boolean; // Chat: not in the history, deleted when closed or after a while idle
  chatProjectId?: string | null; // round 9: Chat only, the ChatProject it is gathered in
  sectionId?: string | null; // round 11: the SidebarSection it is put in, set only when it is in one
  chatTools?: ChatTools | null; // round 13 (SPEC 27.2): Chat only, the tools chosen in this thread; unset follows Settings.chatTools
  forkedFrom?: ForkOrigin; // round 14 (SPEC 30.3): set on a fork, the thread it came from
  importedFrom?: import("./history-import.ts").ImportedOrigin;
}

// A snooze with no wake time: the latest instant a Date can hold (still a safe integer, and the
// server's upper bound for snoozedUntil). It ends when the user wakes the thread or new activity
// arrives; clients must never arm a timer for it.
export const SNOOZE_INDEFINITE = 8_640_000_000_000_000;
export const snoozedIndefinitely = (until: number | null | undefined): boolean => (until ?? 0) >= SNOOZE_INDEFINITE;

// Round 14 (SPEC 30.3): where a fork came from. The title is the source's title when the fork was
// made, for when the source is deleted later. messageId: forked from that message; null: from the
// whole thread or from its last message (from says which).
export interface ForkOrigin {
  threadId: string;
  title: string;
  messageId: string | null;
  from: "message" | "last" | "whole";
  background?: boolean; // explicit user-started parallel work; the source thread keeps running
}

// POST /api/threads/:id/btw streams these JSON lines. Nothing here enters thread storage.
export type BtwMessage =
  | { type: "start"; requestId: string; model: AnswerModel }
  | { type: "text"; text: string }
  | { type: "done" }
  | { type: "error"; code?: "scope_changed" | "cancelled" | "tool_unavailable" | "failed"; message: string };

// A message given a name, so it can be found again. messageId is the row's key in the thread.
export interface Chapter {
  messageId: string;
  title: string;
}

export const PERSONALITIES: Array<{ id: string; label: string; prompt: string }> = [
  { id: "standard", label: "Standard", prompt: "" },
  {
    id: "kort",
    label: "Kort",
    prompt: "Be brief and high-signal. Lead directly with the outcome, file paths and check results in a few tight lines or bullets; skip background explanation, filler transitions and obvious context unless asked. Keep code changes, checks and tool usage just as thorough.",
  },
  {
    id: "grundig",
    label: "Grundig",
    prompt: "Be methodical and thorough. Explain the architecture and root cause clearly, walk through key design trade-offs, edge cases and alternatives considered, and document exact verification steps. Keep explanations well-structured with clear headings or bullets rather than walls of text.",
  },
  {
    id: "vennlig",
    label: "Vennlig",
    prompt: "Be warm, approachable and collaborative like a supportive senior teammate. Acknowledge what the user is building, explain technical choices in clear everyday language without jargon overload, and stay encouraging without empty flattery or sacrificing engineering rigor.",
  },
  {
    id: "lærer",
    label: "Lærer",
    prompt: "Act as an insightful mentor while completing the work. Briefly explain the 'why' behind each change and the underlying concept, point out common pitfalls or subtle details, and end with one or two concrete ideas for what the user could explore or try next.",
  },
];

export interface ModelConfig {
  id: string;
  providerId: string;
  name: string;
  model: string;
  contextWindow: number;
  inputPricePerMTok?: number;
  outputPricePerMTok?: number;
  // Optional tuning. Left out means the provider default.
  maxOutputTokens?: number;
  supportsImages?: boolean; // openai-compatible only; anthropic always sends images
  supportsTools?: boolean; // when unknown, defaults to off for local providers
  thinking?: boolean; // anthropic only; default true, set false for models without adaptive thinking
  effort?: ReasoningEffort; // anthropic output_config.effort, openai-compatible reasoning_effort
  webSearch?: boolean; // round 13: the provider's own web search; default on for anthropic, off for openai-compatible
}

// The key itself never leaves the server.
export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  name: string;
  presetId?: string;
  localKind?: LocalProviderKind;
  baseUrl?: string;
  apiKeyEnv?: string;
  hasKey: boolean;
}

export function modelAllowsTools(model?: Pick<ModelConfig, "supportsTools">, localKind?: LocalProviderKind): boolean {
  return model?.supportsTools ?? !localKind;
}

export const AUTO_SETTLE_HOURS = [24, 72, 168, 336, 720] as const;

export interface Settings {
  /** Legacy settings select the Direct API workspace. */
  workspaceKind?: WorkspaceKind;
  workspaceChosen?: boolean;
  showStartScreenOnLaunch?: boolean;
  enabledExternalDrivers?: string[];
  customAcpAgents?: CustomAcpAgentConfig[];
  checkUpdatesOnStartup?: boolean; // opt-in
  githubAuth?: "gh" | "token" | null;
  agentGitHubAccess?: "off" | "read" | "read-write";
  githubOpenLinks?: boolean;
  githubViews?: GitHubView[];
  customGitHosts?: CustomGitHostConfig[];
  language?: import("./i18n.ts").LanguageSetting;
  welcomeDone?: boolean;
  dictation?: { providerId: string; model: string } | null;
  promptAutocompleteModelId?: string | null; // null follows the conversation model
  promptAutocomplete?: boolean; // opt-in model-backed prompt suggestions, default off
  theme: ThemeSetting;
  defaultModelId: string | null;
  fallbackModelId?: string | null; // global fallback Direct API model when primary fails with retryable error
  fallbackAcpEngineId?: string | null; // global fallback ACP/Pi driver id or "direct" when primary ACP agent fails before output
  defaultPermissionMode: PermissionMode;
  autoOpenAgentThreads: boolean; // open threads made by an agent in a new pane
  autoCompact?: boolean; // shorten old context automatically, default true; manual /compact is always available
  maxStepsPerTurn?: number; // model/tool loop steps in a turn, default 50; see shared bounds below
  modelContext?: ModelContextSettingsPatch; // optional context, independently configured for Chat and Kode
  shortcuts?: Record<string, string>; // rebinds, shortcut id to keys like "Mod+J"
  profileName?: string; // the profile card in Settings → Profil
  memories?: boolean; // the model saves and loads memories (MEMORY.md files), default true; false is no saving and no loading
  alwaysOnTop?: boolean; // placeholder for the Electron version
  artifactPreview?: boolean; // open a new artifact in the panel when the model has written it, default true
  homeStats?: boolean; // the statistics card on the start page, default true
  thinkingSummary?: boolean; // show the model's thinking summary in the thread, when it has one; default true
  thinkingView?: "standard" | "premium"; // round 10 (SPEC 23.11): how thinking looks in Chat; default "standard"
  expandShell?: boolean; // shell tool output starts expanded in the thread; default false
  sidebarLayout?: "standard" | "smart"; // smart: thread cards for what needs you, default "standard"
  autoSettleAfterHours?: number | null;
  autoSettleOnPrClose?: boolean;
  snoozeWakeOnActivity?: boolean;
  hideWorkingThreads?: boolean;
  sidebarGroupBy?: "project" | "inbox";
  sidebarGroupByProject?: boolean; // group inbox threads by project, default false
  sidebarSeparateWorking?: boolean; // show running threads in their own section, default true
  sidebarCollapsed?: "rail" | "hidden"; // round 10 (SPEC 23.9): a hidden sidebar is a thin row of icons, or gone; default "rail"
  downloadDir?: string; // where the Browser panel saves downloads, an absolute path; unset is the default folder
  // Round 12 (SPEC 26.4): imported cookies. Left out means the default noted on each line.
  browserAskSignedIn?: boolean; // ask before an agent acts on a site with imported cookies, default true
  cookieOffer?: "never" | "done"; // the cookie dialog the first time the Browser panel opens: never again, or imported; unset offers it
  // Round 5, Innstillinger. Left out means the default noted on each line; null in a PATCH resets.
  startMode?: StartMode; // the mode the app opens in, default "last"
  startConversation?: "new" | "resume"; // default new; reload and explicit detached-thread links keep their view
  panelTabLayout?: "unified" | "grouped"; // default unified: sessions share the tool tab row
  panelNewTab?: "tools" | "browser"; // + creates a tool start-page tab or a browser tab; default tools
  notifyOnDone?: TurnNotify; // a system notification when a turn ends, default "off"
  soundChime?: "off" | "subtle" | "clear";
  soundOnDone?: boolean; // a short sound when a turn ends, default false
  confirmQuit?: boolean; // ask before the tab closes while a thread runs, default false
  accent?: AccentColor; // default "blue"
  uiFontSize?: number; // 13-16 px, the base text size, default 14
  uiContrast?: number; // v1.2.0: 85-115 in steps of 5, how strong borders and hover surfaces are, default 100
  chatWidth?: ChatWidth; // v1.2.0: how wide the conversation and the message field are, default "comfortable"
  renderMath?: boolean; // v1.2.0: show math between dollar signs as formulas, default true
  codeFontSize?: number; // 11-18 px, code blocks and tool output, default as in the stylesheet
  density?: Density; // default "normal"
  reduceMotion?: boolean; // no animations even when the system allows them, default false
  codeFont?: CodeFont; // default "system", the stylesheet's monospace stack
  codeFontCustom?: string; // optional installed font family, no download; empty follows codeFont
  codeThemeLight?: "app" | "clear" | "warm" | "contrast";
  codeThemeDark?: "app" | "clear" | "warm" | "contrast";
  codeTranscriptView?: "normal" | "thinking" | "detailed"; // default folds when code rows mount; Chat independent
  tabSize?: number; // 2, 4 or 8, for code in the thread, default 4
  wrapCode?: boolean; // wrap long lines in code blocks instead of scrolling, default false
  // Round 6, agent E: skills and messages sent while a run is active.
  autoSkills?: AutoSkills; // what propose_skill does, default "ask"
  disabledSkills?: string[]; // skill folders (absolute paths) the agent does not see
  busyMessages?: BusyMessages; // a message sent while the agent works: queued until the turn ends, or steered into it; default "queue"
  themePreset?: ThemePreset; // round 8: colour theme, default "standard"
  // Round 9 (SPEC 21.1): the Kode start page. Left out means the default.
  // Round 11b (SPEC 25.2): replaced by codeStart. Still read, and moved over: greeting is Tekst (Middels), cards is Prosjektboks.
  codeStartEmpty?: CodeStartEmpty; // without a project, default "greeting"
  codeStartProject?: CodeStartProject; // with a project, default "cards"
  codeStart?: CodeStart; // round 11b (SPEC 25.2): the Kode start page, with and without a project; default "text"
  codeStartSize?: CodeStartSize; // round 11b: the size of the mark and the question with Tekst; default "medium"
  enterKey?: EnterKey; // round 9 (SPEC 21.8): what Enter does in the message field, default "send"
  // Round 11 (SPEC 24.2 and 24.3), Innstillinger → Utseende.
  panelButtons?: PanelButtons; // the panel buttons at the top right, default "together" (Samlet)
  panelStart?: PanelStart; // the side panel: a start page with tools, or tabs at the top; default "tools"
  // Round 13 (SPEC 27.2), Innstillinger → Chat.
  chatTools?: ChatTools; // the tools a new chat starts with, default DEFAULT_CHAT_TOOLS
  webSearchUrl?: string; // the search page the app's own browser opens when the model has no web search of its own; {q} is the query
  // Round 14 (SPEC 30.2), Innstillinger → Utseende: the app's icon, for the window, the status area,
  // the browser tab and (installed with install-local) the app library. Default "boble".
  appIcon?: AppIconId;
  // Diffs, Browser, Notifications and Sidebar project order settings.
  diffLayout?: DiffLayout; // default "stacked"
  diffIgnoreWhitespace?: boolean; // default false
  diffFileState?: DiffFileState; // default "expanded"
  diffColors?: DiffColorScheme; // default "red-green"
  searchEngine?: SearchEngineId; // unified search engine for browser bar & model fallback search
  agentBrowserAccess?: boolean; // allow agents to use the shared browser, default true
  openLinksIn?: OpenLinksIn; // where links in chat/Kode/terminal open, default "system"
  browserDefaultZoom?: number; // default zoom for browser panels without a project override, default 1
  browserAppearance?: ThemeSetting; // preferred color scheme for pages in the browser panel, default "system"
  threadNotifications?: ThreadNotifications; // "off" | "notify" | "sound"; replaces notifyOnDone + soundOnDone
  inAppNotifications?: boolean; // toast when another thread finishes, fails or needs input/approval while focused
  projectOrder?: ProjectOrder; // sidebar, project picker and command palette project order, default "recent"
  // v1.3.0, Innstillinger → Prosjekter → Ingen prosjekt and Utseende → Typografi.
  defaultReasoningEffort?: ReasoningEffort; // effort for new Kode threads without a project setting; unset is the model's own
  localActions?: ProjectAction[]; // actions for Denne datamaskinen (Kode without a project), run in the home folder
  uiFont?: UiFont; // the interface font, default "system"
  // v1.4.0, Innstillinger → Utseende → Arbeidsflate: how much chrome the window shows. Each part is
  // its own switch; the presets Rolig, Enkel (Kode-fokus) and Full set them together. Unset is
  // Rolig, a calm default with the extra buttons tucked into ⋯, menus and shortcuts.
  topbarLayout?: TopbarLayout; // full: the standard top bar; minimal: project / thread, details, panel; default "full"
  topbarShowPanes?: boolean; // the split-pane buttons in the top bar (else in ⋯); default false (Rolig)
  topbarShowExtras?: boolean; // Tema og mods and Festet sammendrag in the top bar even when idle; default false
  sidebarSimple?: boolean; // no mode switch or Ny tråd/Artifacts/Skills rows; a search row and a compact foot; default false
  composerSimple?: boolean; // Kode: no project/environment bar above the message field in a running thread; default false
  composerShowTriggers?: boolean; // the / Kommandoer, $ Skills, @ Filer buttons in the message field; default false
  // v1.4.1: Meldingsfelt-stil. standard: the compact field; large: a taller, calmer T3-style field with
  // a paperclip that opens the file picker directly. Unset is standard.
  composerStyle?: ComposerStyle;
}

export type TopbarLayout = "full" | "minimal";
export const TOPBAR_LAYOUTS: TopbarLayout[] = ["full", "minimal"];
export type ComposerStyle = "standard" | "large";
export const COMPOSER_STYLES: ComposerStyle[] = ["standard", "large"];
export const WORKSPACE_KEYS = ["topbarLayout", "topbarShowPanes", "topbarShowExtras", "sidebarSimple", "composerSimple", "composerShowTriggers", "composerStyle"] as const;
export type WorkspaceKey = (typeof WORKSPACE_KEYS)[number];
export type WorkspaceSettings = Pick<Settings, WorkspaceKey>;
// The settings each Arbeidsflate preset sets; every other workspace key is cleared. Rolig is all
// cleared, which is also what a new install has.
export const SIMPLE_WORKSPACE: WorkspaceSettings = {
  topbarLayout: "minimal", topbarShowPanes: true, sidebarSimple: true, composerSimple: true, composerStyle: "large",
};
export const FULL_WORKSPACE: WorkspaceSettings = { topbarShowPanes: true, topbarShowExtras: true, composerShowTriggers: true };
const standardChrome = (s: WorkspaceSettings) => (s.topbarLayout ?? "full") === "full" && !s.sidebarSimple && !s.composerSimple && (s.composerStyle ?? "standard") === "standard";
export function isCalmWorkspace(s: WorkspaceSettings): boolean {
  return standardChrome(s) && !s.topbarShowPanes && !s.topbarShowExtras && !s.composerShowTriggers;
}
export function isSimpleWorkspace(s: WorkspaceSettings): boolean {
  // The minimal top bar has no extra buttons, so topbarShowExtras does not matter here.
  return s.topbarLayout === "minimal" && s.sidebarSimple === true && s.composerSimple === true && s.topbarShowPanes === true && s.composerStyle === "large" && !s.composerShowTriggers;
}
export function isFullWorkspace(s: WorkspaceSettings): boolean {
  return standardChrome(s) && s.topbarShowPanes === true && s.topbarShowExtras === true && s.composerShowTriggers === true;
}

export interface ModelContextModeSettings {
  dateTime: boolean;
  model: boolean;
  location: boolean;
  locationText: string;
  locationSource: "manual" | "ip";
  locationUpdatedAt?: string;
}
export type ModelContextModePatch = Partial<Omit<ModelContextModeSettings, "locationUpdatedAt">> & { locationUpdatedAt?: string | null };
export type ModelContextSettingsPatch = Partial<Record<Mode, ModelContextModePatch>>;
export const MAX_MODEL_CONTEXT_LOCATION = 160;
export const DEFAULT_MODEL_CONTEXT: Readonly<ModelContextModeSettings> = Object.freeze({
  dateTime: true, model: true, location: false, locationText: "", locationSource: "manual",
});
// Normalize older profiles and malformed stored values without sharing mutable defaults.
export function modelContextOf(settings: Pick<Settings, "modelContext">, mode: Mode): ModelContextModeSettings {
  const value = settings.modelContext?.[mode];
  const text = typeof value?.locationText === "string" ? value.locationText.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim().slice(0, MAX_MODEL_CONTEXT_LOCATION) : "";
  return {
    dateTime: typeof value?.dateTime === "boolean" ? value.dateTime : true,
    model: typeof value?.model === "boolean" ? value.model : true,
    location: typeof value?.location === "boolean" ? value.location : false,
    locationText: text,
    locationSource: value?.locationSource === "ip" ? "ip" : "manual",
    ...(value?.locationSource === "ip" && typeof value?.locationUpdatedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.locationUpdatedAt) && Number.isFinite(Date.parse(value.locationUpdatedAt)) ? { locationUpdatedAt: value.locationUpdatedAt } : {}),
  };
}

export const DEFAULT_MAX_STEPS_PER_TURN = 50;
export const MIN_STEPS_PER_TURN = 1;
export const MAX_STEPS_PER_TURN = 1000;
export function isMaxStepsPerTurn(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_STEPS_PER_TURN && value <= MAX_STEPS_PER_TURN;
}

// Shared by the runner, storage and settings UI, including profiles saved before these options.
export function agentSettingsOf(settings: Pick<Settings, "autoCompact" | "maxStepsPerTurn">): { autoCompact: boolean; maxStepsPerTurn: number } {
  return {
    autoCompact: typeof settings.autoCompact === "boolean" ? settings.autoCompact : true,
    maxStepsPerTurn: isMaxStepsPerTurn(settings.maxStepsPerTurn) ? settings.maxStepsPerTurn : DEFAULT_MAX_STEPS_PER_TURN,
  };
}

// Round 14 (SPEC 30.2): the app icons to choose from. The files are drawn by desktop/icons/render.ts
// (desktop/icons/variants.ts says which SVG each one is drawn from).
export type AppIconId = "boble" | "boble-lys" | "monogram" | "terminal";
export const DEFAULT_APP_ICON: AppIconId = "boble";
export const APP_ICONS: Array<{ id: AppIconId; name: string; note: string }> = [
  { id: "boble", name: "Snakkeboble", note: "Merket fra Kode-startsiden: en samtale med en ledetekst i." },
  { id: "boble-lys", name: "Snakkeboble, lys", note: "Det samme merket som strek, slik det står på startsiden." },
  { id: "monogram", name: "Monogram", note: "A-en, med tverrstreken som en markør i rav." },
  { id: "terminal", name: "Terminal", note: "Et mørkt vindu med en ledetekst." },
];
export const isAppIcon = (value: unknown): value is AppIconId => APP_ICONS.some((icon) => icon.id === value);

// Round 13 (SPEC 27.2): the tools of a chat, switched in the tool menu by the message field.
export type ChatToolId = "web" | "fetch" | "artifacts" | "memory" | "documents" | "python";
export type ChatTools = Record<ChatToolId, boolean>;
export const CHAT_TOOL_IDS: ChatToolId[] = ["web", "fetch", "artifacts", "memory", "documents", "python"];
export const DEFAULT_CHAT_TOOLS: ChatTools = { web: false, fetch: false, artifacts: true, memory: true, documents: true, python: false };

export function chatToolsOf(thread: (Pick<Thread, "chatTools"> & Partial<Pick<Thread, "temporary">>) | undefined, settings: Pick<Settings, "chatTools">): ChatTools {
  const tools = { ...DEFAULT_CHAT_TOOLS, ...settings.chatTools, ...thread?.chatTools };
  if (thread?.temporary) tools.memory = false;
  return tools;
}

export type DiffLayout = "stacked" | "split";
export type DiffFileState = "expanded" | "collapsed";
export type DiffColorScheme = "red-green" | "blue-orange";
export type OpenLinksIn = "app" | "system";
export type ThreadNotifications = "off" | "notify" | "sound";
export type ProjectOrder = "recent" | "created" | "name";
export const BROWSER_ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

export type SearchEngineId = "duckduckgo" | "google" | "bing" | "brave" | "kagi" | "ecosia" | "custom";
export const DEFAULT_SEARCH_ENGINE: Exclude<SearchEngineId, "custom"> = "duckduckgo";
export const SEARCH_ENGINES: ReadonlyArray<{ id: Exclude<SearchEngineId, "custom">; label: string; url: string }> = [
  { id: "duckduckgo", label: "DuckDuckGo", url: "https://duckduckgo.com/?q={q}" },
  { id: "google", label: "Google", url: "https://www.google.com/search?q={q}" },
  { id: "bing", label: "Bing", url: "https://www.bing.com/search?q={q}" },
  { id: "brave", label: "Brave Search", url: "https://search.brave.com/search?q={q}" },
  { id: "kagi", label: "Kagi", url: "https://kagi.com/search?q={q}" },
  { id: "ecosia", label: "Ecosia", url: "https://www.ecosia.org/search?q={q}" },
];

export function searchEngineById(id: string | undefined): { id: Exclude<SearchEngineId, "custom">; label: string; url: string } | undefined {
  return SEARCH_ENGINES.find((engine) => engine.id === id);
}

export function searchEngineOf(settings: Pick<Settings, "searchEngine" | "webSearchUrl">): SearchEngineId {
  if (settings.searchEngine === "custom") return "custom";
  const found = searchEngineById(settings.searchEngine);
  if (found) return found.id;
  if (settings.webSearchUrl) {
    const matched = SEARCH_ENGINES.find((engine) => engine.url === settings.webSearchUrl);
    return matched ? matched.id : "custom";
  }
  return DEFAULT_SEARCH_ENGINE;
}

// Address bar always has a working search template (default DuckDuckGo).
export function browserSearchUrl(settings: Pick<Settings, "searchEngine" | "webSearchUrl">): string {
  const id = searchEngineOf(settings);
  if (id === "custom") return settings.webSearchUrl || searchEngineById(DEFAULT_SEARCH_ENGINE)!.url;
  return searchEngineById(id)!.url;
}

// Explicitly configured search template (used so demo mode stays on demo sources until configured).
export function configuredSearchUrl(settings: Pick<Settings, "searchEngine" | "webSearchUrl">): string | undefined {
  if (settings.searchEngine === "custom") return settings.webSearchUrl || undefined;
  if (settings.searchEngine) return searchEngineById(settings.searchEngine)?.url;
  return settings.webSearchUrl || undefined;
}

// Model web search template: uses the configured engine or falls back to the app's default search
// engine (DuckDuckGo), unless "custom" is explicitly selected without a URL.
export function modelSearchUrl(settings: Pick<Settings, "searchEngine" | "webSearchUrl">): string | undefined {
  if (settings.searchEngine === "custom") return settings.webSearchUrl || undefined;
  return configuredSearchUrl(settings) ?? searchEngineById(DEFAULT_SEARCH_ENGINE)!.url;
}

// Endpoints known to accept OpenAI's Chat Completions `web_search_options` parameter.
export function supportsOpenAiWebSearch(baseUrl?: string): boolean {
  try {
    const host = new URL(baseUrl ?? "").hostname.toLowerCase();
    return host === "api.openai.com" || host === "openrouter.ai";
  } catch {
    return false;
  }
}

export function threadNotificationsOf(settings: Pick<Settings, "threadNotifications" | "notifyOnDone" | "soundOnDone">): ThreadNotifications {
  if (settings.threadNotifications === "off" || settings.threadNotifications === "notify" || settings.threadNotifications === "sound") {
    return settings.threadNotifications;
  }
  if (settings.soundOnDone === true) return "sound";
  if (settings.notifyOnDone && settings.notifyOnDone !== "off") return "notify";
  return "off";
}

export function agentBrowserAllowed(settings: Pick<Settings, "agentBrowserAccess">, project?: Pick<Project, "agentBrowserAccess"> | null): boolean {
  if (typeof project?.agentBrowserAccess === "boolean") return project.agentBrowserAccess;
  return settings.agentBrowserAccess !== false;
}

// How a web search is made, or why it cannot be: the provider's own search when the model and
// endpoint support it, otherwise the app's headless browser using the configured or default search
// engine. The demo model shows marked demo sources until a search page is explicitly configured.
export type WebSearchRoute = "provider" | "browser" | "demo";
export function webSearchRoute(
  model: Pick<ModelConfig, "webSearch" | "supportsTools"> | undefined,
  kind: ProviderKind | undefined,
  settings: Pick<Settings, "webSearchUrl" | "searchEngine">,
  localKind?: LocalProviderKind,
  baseUrl?: string,
): WebSearchRoute | null {
  if (!modelAllowsTools(model, localKind)) return null;
  if (kind === "mock") return configuredSearchUrl(settings) ? "browser" : "demo";
  const nativeWebSearch = !localKind && !!model && !!kind && (
    kind === "anthropic"
      ? model.webSearch !== false
      : kind === "openai-compatible" && model.webSearch === true && supportsOpenAiWebSearch(baseUrl)
  );
  if (nativeWebSearch) return "provider";
  return modelSearchUrl(settings) ? "browser" : null;
}

export interface ChatFile { id: string; threadId: string; name: string; mime: string; bytes: number; createdAt: number; url: string }

// A source a web search or a read page gave, as a small card under the step.
export interface WebSource {
  title: string;
  url: string;
  snippet?: string;
  favicon?: string; // a data URL, when the app could read the site's icon
  demo?: boolean; // made up by the demo model, not a real page
}

export type PanelButtons = "together" | "separate";
export type PanelStart = "tools" | "tabs";

// "newline": Enter makes a new line, and Ctrl+Enter (Cmd+Enter) sends.
export type EnterKey = "send" | "newline";

export type CodeStartEmpty = "greeting" | "cards";
export type CodeStartProject = "cards" | "greeting";
// Round 11b (SPEC 25.2): Tekst, Token-historikk or Prosjektboks, and the size of Tekst.
export type CodeStart = "text" | "tokens" | "projects";
export type CodeStartSize = "small" | "medium" | "large";

export type AutoSkills = "ask" | "auto" | "off";
export type BusyMessages = "queue" | "steer";

// Memories: one line each, in MEMORY.md in the global config folder or in .agentic/ in a project.
export type MemoryScope = "global" | "project";

export interface MemoryItem {
  id: string; // a hash of the text, so it changes when the text does
  scope: MemoryScope;
  projectId?: string;
  text: string;
  flagged?: boolean; // looks like a secret: shown so it can be removed, never given to the model
}

export interface MemoryList {
  enabled: boolean; // Settings.memories
  global: { file: string; items: MemoryItem[] };
  projects: Array<{ projectId: string; name: string; file: string; items: MemoryItem[]; error?: string }>;
}

// A skill as Innstillinger → Skills shows it. Opaque ids: u:<folder>, p:<projectId>:<root>:<folder>, or read-only a:<folder>.
export interface SkillInfo {
  id: string;
  name: string;
  description: string;
  source: "user" | "project" | "app";
  projectId: string | null;
  projectName: string | null;
  path: string; // the skill folder
  enabled: boolean;
  createdByAgent: boolean; // created-by: agent in the frontmatter
  editable: boolean; // false for app assets and symlinks outside the skills folder
  shadowed: boolean; // a project/user skill with the same name wins over this global/app skill
}

export interface SkillDetail extends SkillInfo {
  body: string; // SKILL.md without the frontmatter
}

export type StartMode = "last" | "chat" | "code";
export type TurnNotify = "off" | "unfocused" | "always";
export type AccentColor = "blue" | "violet" | "green" | "orange" | "pink" | "red" | "graphite";
export type Density = "compact" | "normal" | "comfortable";
export type CodeFont = "system" | "jetbrains" | "fira" | "cascadia" | "dejavu" | "ubuntu" | "liberation";
export const CODE_FONTS: CodeFont[] = ["system", "jetbrains", "fira", "cascadia", "dejavu", "ubuntu", "liberation"];
// v1.3.0: the font for everything outside code. Installed fonts only, nothing is downloaded.
export type UiFont = "system" | "inter" | "ubuntu" | "noto";
export const UI_FONTS: UiFont[] = ["system", "inter", "ubuntu", "noto"];

// The branch chip above the message field. Read from .git/HEAD, never by running git.
export interface GitInfo {
  branch: string | null; // null when the folder is not a git checkout
  detached: boolean; // HEAD is a commit, and branch is its short hash
}

export type StatsRange = "all" | "30d" | "7d";

// The statistics card on the start page. Counted from the same usage events as ProfileStats.
export interface HomeStats {
  range: StatsRange;
  sessions: number; // threads with at least one run in the range
  messages: number; // user messages in the range
  totalTokens: number;
  activeDays: number;
  currentStreak: number;
  longestStreak: number; // within the range
  peakHour: number | null; // 0-23, local time, the hour with the most runs
  favoriteModel: { modelId: string; name: string } | null;
  byModel: Array<{ modelId: string; name: string; tokens: number; runs: number }>;
  heat: Array<{ date: string; tokens: number; runs: number }>; // 25 whole weeks and this one up to today, Monday first, oldest first
}

// Artifacts: single-file programs, in HTML or (round 15, SPEC 31) a React component in JSX or
// TSX. They are untrusted, and only ever run on the preview server's origin, in a sandboxed
// iframe or in the Browser panel.
export type ArtifactLang = "html" | "jsx" | "tsx";
export const ARTIFACT_LANGS: readonly ArtifactLang[] = ["html", "jsx", "tsx"];

export interface ArtifactSummary {
  id: string;
  title: string;
  lang: ArtifactLang; // what the file is; html holds the source whatever it is
  threadId: string | null; // the thread it came from, null when made by hand or the thread is gone
  threadTitle: string | null;
  messageId: string | null;
  sourceKey: string | null; // identifies the code block within the message, set by the UI
  projectId: string | null;
  size: number; // characters of source
  hasPrevious: boolean; // one earlier version is kept
  previewUrl: string; // on the preview origin, with a key that only this run of the server knows
  createdAt: number;
  updatedAt: number;
}

export interface Artifact extends ArtifactSummary {
  html: string;
  previousHtml: string | null;
}

export const MAX_ARTIFACT_HTML = 2 * 1024 * 1024;

export interface ProfileStats {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  threads: number;
  runs: number;
  activeDays: number;
  currentStreak: number; // days in a row up to today (or yesterday)
  longestStreak: number;
  peakDay: { date: string; tokens: number } | null; // date is YYYY-MM-DD, local time
  days: Array<{ date: string; tokens: number; runs: number }>; // the last 28 days, oldest first
  byModel: Array<{ modelId: string; name: string; tokens: number; runs: number }>;
  costUsd: number | null; // summed over threads with a price set, null when none has one
  // v0.5, the profile page.
  longestRunMs: number | null; // the longest finished run, start to end
  year: Array<{ date: string; tokens: number; runs: number }>; // 52 whole weeks and this one up to today, Monday first, oldest first
}

// How full a thread's context window is, split by what fills it. Estimated from the stored
// messages, the system prompt and the tool list at about four characters a token, and scaled to
// the provider's own count from the last step when there is one.
export interface ContextUsage {
  threadId: string;
  contextWindow: number;
  usedTokens: number;
  measured: boolean; // usedTokens is the provider's count, not only the estimate
  parts: { messages: number; system: number; tools: number; compactBuffer: number; free: number };
  tools: number; // how many tool definitions are sent
  skills: number; // how many skills are listed in the system prompt
}

export interface ProviderPreset {
  id: string;
  name: string;
  kind: "openai-compatible" | "anthropic";
  baseUrl: string;
  apiKeyEnv?: string;
  category?: "cloud" | "gateway" | "local";
  modelDiscovery?: "auto" | "manual";
  authHeader?: "api-key";
  keyRequired: boolean;
  local?: boolean;
  docsUrl?: string;
  checked: boolean; // base URL confirmed in the provider's own docs
  beta?: boolean; // not yet tried with a real key
  note?: string;
  tier?: "primary" | "extra"; // primary presets are shown first; "custom" has none
}

export interface ListedModel {
  id: string;
  name: string;
  contextWindow: number;
  contextSource: "api" | "table" | "default"; // where the context size came from
  supportsTools?: boolean;
  supportsImages?: boolean;
}

export interface DetectedLocalProvider {
  presetId: string;
  modelCount: number;
}

export const LOCAL_MODEL_CONTEXT_OPTIONS = [4_096, 8_192, 16_384, 32_768, 65_536] as const;
export const LOCAL_MODEL_RAM_RESERVE_GIB = 4;

export interface LocalModelHardware {
  availableRamGiB: number;
  freeGpuGiB?: number;
}

export interface LocalModelSuggestion {
  name: string;
  ollamaId: string;
  ggufUrl: string;
  ggufQuantization: string;
  placement: "gpu" | "ram";
  estimatedRamGiB: number;
  estimatedGpuGiB?: number;
  supportsTools: boolean;
}

export interface LocalModelRecommendations {
  hardware: LocalModelHardware;
  contextTokens: number;
  suggestions: LocalModelSuggestion[];
}

export interface GlobalConfig {
  dir: string;
  agentsMd: string | null;
  settings: { model?: string; permissionMode?: PermissionMode; personality?: string };
  settingsError?: string;
}

// Lagring (Innstillinger): what the app's own data folder holds, and what can be cleaned up.
// Sizes are bytes as the files report them. Nothing outside the data folder is ever deleted.
export type StorageCategoryId = "database" | "artifacts" | "images" | "uploads" | "screenshots" | "browser" | "logs" | "temp" | "other";
export type StorageActionId = "browser-cache" | "browser-all" | "orphans" | "archived" | "vacuum" | "logs";

export interface StorageCategory {
  id: StorageCategoryId;
  bytes: number;
  files: number;
}

export interface StorageAction {
  id: StorageActionId;
  bytes: number; // estimate of what it frees
  count: number; // files or threads it touches
  available: boolean;
  reason?: string; // why it cannot run now
}

export interface StorageReport {
  dataDir: string;
  total: number; // the categories added up; the downloads are not part of it
  categories: StorageCategory[];
  actions: StorageAction[];
  archivedDays: number;
  downloads: { dir: string; bytes: number; files: number; capped: boolean } | null; // the user's folder, counted only
  at: number;
}

export interface StorageCleanResult {
  freed: number; // the total before minus the total after
  done: Array<{ id: StorageActionId; count: number; error?: string }>;
  report: StorageReport;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  contextTokens: number;
  costUsd: number | null;
}

// Display-only snapshot of the actual answering model. Stored with the event so later model or
// provider renames/deletion cannot relabel historical answers. Never supplied to model history.
export interface AnswerModel {
  modelId: string;
  modelName?: string;
  model?: string;
  providerId?: string;
  providerName?: string;
}

// Stored per thread with an increasing seq. Replaying them rebuilds the conversation.
export type ThreadEvent =
  // from: set when another thread sent it. attachments: what @ added; contents go to the model only.
  // held: waits for UserPromptSubmit hooks (Innstillinger → Hooks). It counts as sent, to the
  // model and to a history rebuilt from the log (fork.ts), only after a later user.checked.
  | { type: "user.message"; messageId: string; text: string; from?: ThreadRef; attachments?: Attachment[]; held?: boolean; receiptTracked?: boolean }
  // A model has begun responding to a request containing this message, not merely queued it.
  | { type: "user.received"; messageId: string; runId: string }
  | { type: "user.checked"; messageId: string }
  // A held message that never reached the model because its check did not finish: stopped by the
  // user, by a shutdown, or still queued at a restart. A hook that stopped it is a hook.ran instead.
  | { type: "user.unsent"; messageId: string; reason: "interrupted" | "restart" }
  // Sent while a run is active. A later user.message with the same messageId means it left the queue.
  // steer: goes into the running turn at the next step instead of waiting for the turn to end.
  | { type: "user.queue-removed"; messageId: string }
  // position: the message was moved to this place in the queue (from 0); left out, it keeps its place.
  | { type: "user.queued"; messageId: string; text: string; from?: ThreadRef; attachments?: Attachment[]; steer?: boolean; editable?: boolean; steerable?: boolean; position?: number }
  | { type: "run.started"; runId: string; modelId: string; model?: AnswerModel }
  | { type: "model.changed"; from: AnswerModel; to: AnswerModel; fallback?: boolean; runId?: string }
  | { type: "text.delta"; runId: string; messageId: string; text: string }
  | { type: "history.answer"; messageId: string; text: string; note?: import("./history-import.ts").ImportedToolNote }
  | { type: "thinking.delta"; runId: string; blockId: string; text: string }
  | { type: "thinking.done"; runId: string; blockId: string; durationMs: number }
  | { type: "tool.started"; runId: string; callId: string; tool: string; summary: string; input: unknown; status: ToolStatus }
  | { type: "tool.updated"; runId: string; callId: string; title?: string; detail: AcpToolDetail }
  | { type: "tool.output"; runId: string; callId: string; text: string }
  // screenshotId, when set, is served by GET /api/screenshots/:id.
  // sources: what a web search found or the page a web read gave (round 13).
  | { type: "tool.finished"; runId: string; callId: string; status: ToolStatus; result?: string; durationMs: number; screenshotId?: string; sources?: WebSource[]; files?: ChatFile[] }
  | { type: "plan.updated"; runId: string; entries: AcpPlanEntry[] | null }
  | { type: "question.requested"; threadId: string; runId: string; requestId: string; callId: string; questions: UserQuestion[] }
  | { type: "question.resolved"; runId: string; requestId: string; cancelled: boolean; answers: UserAnswer[]; reason?: UserInputCloseReason }
  // allowAlways: what "Tillat alltid" saves, such as "git status …" or an exact command.
  | { type: "approval.requested"; runId: string; approvalId: string; callId: string; title: string; detail: string; canAllowAlways: boolean; allowAlways?: string; preview?: ApprovalPreview }
  | { type: "approval.resolved"; runId: string; approvalId: string; decision: ApprovalDecision }
  | { type: "thread.spawned"; runId: string; childThreadId: string; title: string; model?: AnswerModel }
  | { type: "turn.changes"; runId: string; turnId: string; files: ChangedFile[] }
  | { type: "turn.reverted"; turnId: string }
  | { type: "context.compacted"; runId: string; beforeTokens: number; afterTokens: number }
  // delta: an external agent's own split of this step, for Bruk (ACP / Pi). usage stays the thread total.
  | { type: "usage"; runId: string; usage: Usage; delta?: DriverUsageDelta }
  | { type: "pr-watch.activity"; activity: PrWatchActivity }
  // The provider said wait (429, 5xx): the run tries again after waitMs. attempt counts from 1.
  | { type: "run.retrying"; runId: string; attempt: number; maxAttempts: number; waitMs: number; reason: string }
  // A hook (Innstillinger → Hooks) that stopped something, added feedback or context, or failed.
  // Runs that did nothing noteworthy are only shown in Innstillinger. callId: the tool call it ran for.
  | { type: "hook.ran"; runId: string; hookId: string; name: string; event: HookEvent; outcome: HookOutcome; exitCode: number | null; durationMs: number; effect: "blocked" | "feedback" | "context" | "error"; message?: string; callId?: string; messageId?: string }
  | { type: "run.finished"; runId: string; status: RunStatus; error?: string; failure?: DriverFailure };

export type TeamTaskStatus = "todo" | "doing" | "done";

export interface TeamTask {
  id: string;
  projectId: string;
  title: string;
  status: TeamTaskStatus;
  ownerThreadId: string | null;
  createdByThreadId: string | null; // null when the user added it
  createdAt: number;
  updatedAt: number;
}

export interface ThreadRef {
  threadId: string;
  title: string;
}

export type AttachmentRef =
  | { kind: "file" | "dir"; path: string }
  | { kind: "thread"; threadId: string }
  | { kind: "image"; imageId: string; name?: string } // uploaded with POST /api/images
  | { kind: "upload"; uploadId: string; name?: string }; // a text file from the disk, uploaded with POST /api/uploads

// Images and files together, per message.
export const MAX_ATTACHMENTS = 20;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_TEXT_UPLOAD_BYTES = 512 * 1024; // UTF-8 bytes per text file from the disk

export interface Attachment {
  kind: "file" | "dir" | "thread" | "image" | "upload";
  label: string;
  path?: string;
  threadId?: string;
  imageId?: string; // served by GET /api/images/:id
  uploadId?: string; // a text file from the disk, kept in the data folder
  truncated?: boolean;
}

export interface CommandInfo {
  name: string; // without the slash
  description: string;
  kind: "builtin" | "skill";
  source?: "project" | "user" | "app"; // skills only
  aliases?: string[]; // other names, e.g. the Norwegian ones from before
  args?: string; // hint shown after the name, e.g. "<mål>"
  mode?: "code" | "chat"; // skills only: the mode it is written for; both when absent
  scope?: "code" | "project" | "chat" | "plain-chat"; // built-ins only
  group?: "conversation" | "model" | "agent" | "workspace" | "app";
  slashReserved?: boolean; // a built-in owns this skill's / name; use $ instead
}

export interface MentionItem {
  kind: "file" | "dir" | "thread";
  label: string;
  path?: string;
  threadId?: string;
  running?: boolean; // threads only
}

// Kode Studio: GET /api/projects/:id/search?q=… — literal, case-insensitive text search across the
// project, bounded (200 matches, 60 files, 1 MB per file) and never in .env*, .git or node_modules.
export interface ProjectSearchMatch {
  path: string;
  line: number;
  column: number; // 1-based, in characters of the full line
  preview: string; // the line, trimmed and clipped around the match
}

export interface ProjectSearchResult {
  matches: ProjectSearchMatch[];
  truncated: boolean;
}

export type ThreadEventEnvelope = { seq: number; threadId: string; at: number; event: ThreadEvent };

export type ApprovalDecision = "allow" | "allow-always" | "deny";

export interface ChangedFile {
  path: string;
  change: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  /** Binary/invalid UTF-8 is never presented as an empty text diff. */
  binary?: boolean;
  /** False for bounded large-file replacement; absent on older saved events. */
  countsExact?: boolean;
  /** Another writer changed this file between this turn's file-tool writes. Undo needs consent. */
  overlapping?: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  kind: "file" | "dir";
  size?: number;
}

export interface FileContent {
  path: string;
  text: string | null;
  size: number;
  binary: boolean;
  truncated: boolean;
}

export interface TurnDiff {
  turnId: string;
  files: Array<ChangedFile & { before: string | null; after: string | null }>;
}

export type DiffScope = "turn" | "working" | "branch";

export interface GitDiffFile extends Pick<TurnDiff["files"][number], "path" | "before" | "after" | "binary"> {
  added: number;
  removed: number;
  status?: ChangedFile["change"] | "renamed";
  oldPath?: string;
  tooLarge?: boolean;
}

export interface GitDiffResponse {
  scope: Exclude<DiffScope, "turn">;
  baseRef?: string;
  headRef?: string;
  files: GitDiffFile[];
  truncated?: boolean;
  isGitRepo: boolean;
}

export interface InlineDiffComment {
  id: string;
  path: string;
  side: "old" | "new";
  startLine: number;
  endLine: number;
  snippet: string;
  body: string;
}

export interface SecretFieldSpec {
  name: string;
  label: string;
  placeholder?: string;
  secret?: boolean;
}

export interface SecretRequest {
  id: string;
  threadId: string;
  label: string;
  reason: string;
  placeholder?: string;
  url?: string;
  fields?: SecretFieldSpec[];
  createdAt: number;
}

export const MAX_SECRET_FIELD_LENGTH = 16_384;

export interface Bootstrap {
  hostname?: string;
  uiMods?: UiModsState;
  mcp?: McpState; // MCP servers, masked (shared/mcp.ts)
  secretRequests?: SecretRequest[];
  prWatches?: PrWatch[];
  build: BuildInfo;
  settings: Settings;
  projects: Project[];
  threads: Thread[];
  providers: ProviderConfig[];
  models: ModelConfig[];
  artifacts: ArtifactSummary[]; // newest first, without the HTML
  chatProjects?: ChatProject[]; // round 9
  sections?: SidebarSection[]; // round 11
  keyring?: KeyringStatus; // round 14 (SPEC 30.1)
}

// Round 14 (SPEC 30.1): where API keys and the GitHub token are kept. "keyring": the system keyring
// (Secret Service). "session": it could not be used, so keys set now last until the app closes.
// "pending": the keyring has not answered yet, right after start. legacy: keys.json from before 0.10
// is still in the data folder, and why it was not moved.
export type KeyringReason = "no-service" | "locked" | "error";
export interface KeyringStatus {
  store: "keyring" | "session" | "pending";
  reason?: KeyringReason;
  legacy: { reason: KeyringReason | "pending" | "readback" | "unreadable" | "delete" } | null;
}

export interface PlaytestState {
  projectId: string;
  status: "stopped" | "starting" | "running" | "error";
  url?: string;
  terminalId?: string;
  error?: string;
}

export interface BrowserState {
  url: string;
  pendingUrl?: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  native?: boolean; // SPEC 29.3: the page is a real view in the Electron window, not frames
}

// Read-only, bounded metadata for manual annotation of a frozen viewport. No form values.
export interface AnnotationElement {
  tag: string;
  selector: string;
  text: string;
  color: string;
  font: string;
  rect: { x: number; y: number; w: number; h: number };
}
export interface BrowserAnnotationSnapshot {
  pngBase64: string;
  url: string;
  width: number;
  height: number;
  elements: AnnotationElement[];
}

// Round 10 (SPEC 23.1): a tab in the Browser panel. The first tab has the id "".
export interface BrowserTabInfo {
  id: string;
  threadId?: string; // owned by this thread; panel selection does not retarget its tools
  url: string;
  title: string;
  loading: boolean;
  favicon?: string; // a data URL of at most 64 KB, read from the page's own icon
}

// Round 10 (SPEC 23.1): bookmarks and history imported from a Chrome profile on this machine. Only
// Bookmarks and History are read, only when the user asks, and never cookies, passwords, cards or
// sessions.
export type ChromeBrowserKind = "chrome" | "chromium";
export interface ChromeProfileInfo {
  browser: ChromeBrowserKind;
  profile: string; // the folder name, like "Default" or "Profile 1"
  label: string; // «Google Chrome · Standard»
  bookmarks: boolean; // a Bookmarks file is there
  history: boolean; // a History file is there
}
export interface ImportedBookmark {
  title: string;
  url: string;
  folder: string; // «Bokmerkelinjen / Jobb», empty at the top
}
export interface ImportedVisit {
  title: string;
  url: string;
  visitedAt: number; // ms since 1970
  visits: number;
}
export interface ChromeImportPreview {
  source: { browser: ChromeBrowserKind; profile: string; label: string };
  bookmarks: number;
  history: number;
  sampleBookmarks: ImportedBookmark[];
  sampleHistory: ImportedVisit[];
}
export interface BrowserImported {
  importedAt: number | null;
  source: { browser: ChromeBrowserKind; profile: string; label: string } | null;
  bookmarks: ImportedBookmark[];
  history: ImportedVisit[];
}

// REST, all under /api, cookie auth, JSON. Mutations require an allowed Origin.
//
// POST   /api/auth/exchange                 { token }, sets the cookie
// GET    /api/bootstrap                     Bootstrap
// POST   /api/ws-ticket                     { ticket }
//
// POST   /api/projects                      { name, path }  (creates the folder if missing)
// PATCH  /api/projects/:id                  Partial<Pick<Project, "name" | "permissionMode" | "color" | "icon" | "defaultModelId" | "path">>
//                                            path moves the project to another folder, 409 while a thread runs
// GET    /api/projects/:id/config           ProjectConfig  global and .agentic/ layers, the project wins
// PUT    /api/projects/:id/instructions     { text }  writes .agentic/AGENTS.md
// DELETE /api/projects/:id                  removes it from the app, never the folder
// GET    /api/fs/browse?path=               { path, parent, dirs: FileEntry[] }  for the folder picker
// POST   /api/fs/pick-folder                { start?, title? } => { path: string | null }, native Ubuntu chooser
//
// POST   /api/threads                       { projectId, mode, modelId? }
// PATCH  /api/threads/:id                   Partial<Pick<Thread, "title" | "archived" | "modelId">>
// DELETE /api/threads/:id
// GET    /api/threads/search?q=             Thread[]
// GET    /api/threads/:id/events?after=&limit=   ThreadEventEnvelope[]  oldest first
// GET    /api/threads/:id/events?tail=N          the last N events, oldest first
// POST   /api/threads/:id/messages          { text, attachments?: AttachmentRef[], skill?, shell?, review? }
//                                            review: true sends the thread's file changes for a code review.
//                                            => { messageId, queued }  queues if a run is active.
//                                            skill: name from /commands, text is its arguments.
//                                            shell: command for !, needs no model and uses normal approvals.
// POST   /api/threads/:id/compact           runs compaction now, 409 while a run is active
// POST   /api/threads/:id/stop
// POST   /api/threads/:id/questions/:requestId { runId, answers?: UserAnswer[], cancelled?: boolean }
// POST   /api/threads/:id/secret/:requestId    { values: Record<string, string> } or { cancelled: true }
//                                            rejects stale runs and replies for another thread.
// POST   /api/approvals/:id                 { decision: ApprovalDecision }
//
// GET    /api/projects/:id/tree?path=       FileEntry[]
// GET    /api/projects/:id/file?path=       FileContent
// GET    /api/local/files/root             { path: absoluteHome } manual file panel only
// GET    /api/local/files/tree?path=       FileEntry[] (absolute paths, read only)
// GET    /api/local/files/file?path=       FileContent (absolute path, read only)
// POST   /api/projects/:id/stop-all         { stopped: number }
// GET    /api/projects/:id/usage            Usage summed over the project's threads, contextTokens is 0
// GET    /api/projects/:id/commands         CommandInfo[]  built-ins and skills
// GET    /api/commands                      CommandInfo[]  for threads without a project
// GET    /api/projects/:id/mentions?q=      MentionItem[]
// GET    /api/projects/:id/layout           { layout: unknown }  pane grid, opaque to the server
// PUT    /api/projects/:id/layout           { layout }  use "chat" as id for threads without a project
// POST   /api/projects/:id/init             { path }  writes an AGENTS.md template, 409 if it exists
// GET    /api/projects/:id/terminals         { terminalId, title, exited }[]  to reattach after a reload
// GET    /api/projects/:id/terminal-drawer   DrawerTerminal[]
// POST   /api/projects/:id/terminal-drawer   start a shell, returns DrawerTerminal
// DELETE /api/projects/:id/terminal-drawer/:terminalId  close the shell
// GET    /api/projects/:id/scripts         ProjectScriptsSnapshot
// GET    /api/projects/:id/scripts/suggestions  ProjectScript[]
// PUT    /api/projects/:id/scripts         { scripts?, trustRepoHash?: string | null } → ProjectScriptsSnapshot
// POST   /api/projects/:id/scripts/:scriptId/run  { repoHash? } → ProjectScriptRunState
// POST   /api/projects/:id/scripts/:scriptId/stop  ProjectScriptRunState
// GET    /api/updates                      UpdateItemStatus[]
// POST   /api/updates/check                { ids?, force? } → UpdateItemStatus[]
// POST   /api/updates/apply                { ids? } → UpdateItemStatus[]
// GET    /api/projects/:id/playtest         PlaytestState
// GET    /api/screenshots/:id               image/png
// GET    /api/turns/:id/diff                TurnDiff
// POST   /api/turns/:id/revert              { force? }  409 { error, conflicts: string[] } if files changed since
// POST   /api/projects/:id/open-vscode
// POST   /api/projects/:id/playtest/start   PlaytestState
// POST   /api/projects/:id/playtest/stop    PlaytestState
//
// POST   /api/model-context/location        { mode: "chat" | "code" } -> Settings; explicit IP lookup only
// GET    /api/settings                      Settings
// PATCH  /api/settings                      Partial<Settings>; modelContext deep-merges each mode
// POST   /api/providers                     ProviderConfig fields + apiKey?
// POST   /api/providers/local/detect        DetectedLocalProvider[]; fixed loopback defaults, no credentials
// POST   /api/providers/local/recommend     { source, mode, contextTokens, availableRamGiB?, freeGpuGiB? } => LocalModelRecommendations
// PATCH  /api/providers/:id
// DELETE /api/providers/:id
// POST   /api/providers/:id/test            { modelId? } => { ok, message }
// GET    /api/provider-presets              ProviderPreset[]
// POST   /api/providers/:id/models/fetch    ListedModel[]  reads the provider's /models with the stored key
// POST   /api/providers/:id/models          { models: Array<{ model, name?, contextWindow?, supportsTools?, supportsImages? }> } => ModelConfig[]
// GET    /api/projects/:id/tasks            TeamTask[]  the shared task list for Agent Teams
// POST   /api/projects/:id/tasks            { title, ownerThreadId? } => TeamTask
// PATCH  /api/tasks/:id                     { status?, title?, ownerThreadId? } => TeamTask
// DELETE /api/tasks/:id
// GET    /api/profile                       ProfileStats  counted from the database
// GET    /api/stats?range=all|30d|7d        HomeStats  for the start page
// GET    /api/projects/:id/git              GitInfo  from .git/HEAD, no git command
// GET    /api/projects/:id/git/diff         GitDiffResponse  scope=working|branch, optional base ref
// GET    /api/threads/archived              Thread[]  archived threads, newest first
// GET    /api/config                        GlobalConfig  the global folder
// PUT    /api/config/agents-md              { text }  writes the global AGENTS.md
// GET    /api/storage?days=30               StorageReport  sizes per category and cleanup estimates
// POST   /api/storage/clean                 { actions: StorageActionId[], archivedDays? } => StorageCleanResult
// POST   /api/models, PATCH|DELETE /api/models/:id
//
// PATCH  /api/projects/:id                  also { pinned: boolean }
// GET    /api/artifacts                     ArtifactSummary[]  newest first
// POST   /api/artifacts                     { html, lang?, title?, threadId?, messageId?, sourceKey? } => Artifact
// GET    /api/artifacts/:id                 Artifact
// PATCH  /api/artifacts/:id                 { title?, html? } => Artifact  new html keeps the old as previousHtml
// POST   /api/artifacts/:id/duplicate       Artifact
// POST   /api/artifacts/:id/restore         Artifact  swaps html and previousHtml
// DELETE /api/artifacts/:id
// GET    /api/artifacts/:id/download        the file as an attachment: .html, or .jsx/.tsx as text
// POST   /api/previews                      { html, lang? } => { url }  a snapshot on the preview origin, for the artifact panel
//
// v0.5 (navigation):
// PATCH  /api/threads/:id                   also { pinned: boolean }
// POST   /api/threads                       also { sideOf: threadId }  a side chat in the same project, linked back
//
// Round 9 (SPEC 21):
// POST   /api/threads                       also { mode: "code", projectId: null }  Kode on Denne datamaskinen, without tools
//                                            also { chatProjectId }  a chat in a Chat project
// GET    /api/projects/:id                  Project  read again, with folderMissing checked now
// POST   /api/projects/:id/relink           { path }  connects the project to an existing folder: realpath, a directory,
//                                            the same checks as a new project; 409 while a thread runs
// POST   /api/chat-projects                 { name } => ChatProject
// PATCH  /api/chat-projects/:id             { name?, pinned?, color?, icon?, instructions?, memoryMode?, autoMemory?, expected? } => ChatProject
// expected: immutable {name,icon,color,instructions,memoryMode,autoMemory}; 409 on a stale editable snapshot
// GET/POST /api/chat-projects/:id/memories   => ChatProjectMemoryList / {text} => ChatProjectMemory
// PUT/DELETE /api/chat-projects/:id/memories/:memoryId  {text} for PUT
// POST /api/chat-projects/:id/memories/clear => {removed}; shared mode intentionally edits global CHAT memories
// DELETE /api/chat-projects/:id             the chats stay, outside any project
// PATCH  /api/threads/:id                   also { chatProjectId: string | null }  Chat threads only
// PUT    /api/projects/local/layout         the pane grid of Kode without a project, like "chat"
// POST   /api/threads/:id/fork              { from?: "last" }  "last" copies only the last message and its answer
// GET    /api/threads/:id/context           ContextUsage
// PATCH  /api/projects/:id                  icon may also be "emoji:<emoji>", "mono:<1-3 chars>" or "file:<uuid>.<ext>", see isProjectIcon
// POST   /api/projects/:id/icon             { mime, data (base64) } a PNG, SVG, ICO or WebP up to MAX_PROJECT_ICON_BYTES; sets icon to "file:…" and returns the project
// GET    /api/projects/:id/icon             the uploaded image, for an <img> only (nosniff, sandboxed)
// DELETE /api/projects/:id/icon             back to the default icon (the favicon when the project has one)
//
// Round 11 (SPEC 24.6):
// POST   /api/sections                      { name, mode } => SidebarSection  last in its mode
// PATCH  /api/sections/:id                  { name } => SidebarSection
// DELETE /api/sections/:id                  the threads stay, back where they were
// PATCH  /api/threads/:id                   also { sectionId: string | null }  a section of the thread's own mode
//
// v0.6 (downloads in the Browser panel):
// GET    /api/downloads                     { dir, defaultDir, items: DownloadItem[] }  newest first
// POST   /api/downloads/:id/cancel          stops a download under way
// DELETE /api/downloads/:id?file=1          off the list; file=1 also deletes the file (the UI asks first)

// Round 10 (import from Chrome, SPEC 23.1; only Bookmarks and History are ever read):
// GET    /api/browser/chrome-profiles                         ChromeProfileInfo[]
// POST   /api/browser/chrome-import/preview  { browser, profile, history? }  ChromeImportPreview, nothing is kept
// POST   /api/browser/chrome-import          { browser, profile, history? }  { bookmarks, history, source, importedAt }
// GET    /api/browser/imported                                BrowserImported
// DELETE /api/browser/imported                                removes what was imported

// v0.6 (servers the app's own processes started):
// GET    /api/servers                       RunningServer[]
// POST   /api/servers/:id/stop              stops the process that listens, only one the app started

// A local server seen in the output of a command, terminal or Playtest that the app started, and
// confirmed to listen. Never a scan of the machine's ports.
export interface RunningServer {
  id: string;
  port: number;
  url: string; // http://localhost:<port>
  projectId: string;
  threadId: string | null; // the thread whose command started it
  source: "command" | "terminal" | "playtest";
  command: string; // the command, or the terminal's title
  startedAt: number; // when it was seen first
  pid: number | null; // the process that listens, when it is known
}

// A file downloaded in the Browser panel. Nothing is ever opened or run.
export interface DownloadItem {
  id: string;
  projectId: string;
  url: string;
  filename: string; // made safe, and numbered if the name was taken
  path: string | null; // where it is, once done
  state: "progress" | "done" | "canceled" | "error";
  receivedBytes: number;
  totalBytes: number; // 0 when the server did not say
  startedAt: number;
  finishedAt: number | null;
  error?: string;
}
// PATCH  /api/threads/:id                   also { goalPaused: boolean }  pauses or resumes the goal's clock
// PATCH  /api/threads/:id                   also { chapter: { messageId, title: string | null } }  null removes it
// POST   /api/threads/:id/fork               also { messageId }  a new thread with the conversation up to and with that message
// POST   /api/images                        { name, mime, data } data is base64 => { id }  png, jpeg, webp or gif
// POST   /api/uploads                       { name, text } => { id }  a text file from the disk, max MAX_TEXT_UPLOAD_BYTES, no binary
// GET    /api/projects/:id/mentions?q=&kind=dir   folders only, for Legg til mappe
// GET    /api/images/:id                    the image, for attachments of kind "image"
//
// Round 6, agent E (memories, skills, steering):
// POST   /api/threads/:id/messages          also { steer?: boolean }  while a run is active: true sends the message into
//                                            the running turn at the next step (between tool calls, or when the model
//                                            stops writing), false queues it. Left out: Settings.busyMessages decides.
//                                            => { messageId, queued, steer }  a steered message is logged as user.queued
//                                            with steer: true, and as user.message when the turn takes it in.
// PATCH  /api/threads/:id/queue/:messageId  { steer: boolean } => { messageId, steer }  turns a queued message into a
//                                            steered one or back; 404 when it has left the queue
// POST   /api/threads/:id/queue/:messageId/move  { to: "up" | "down" | "top" } => { messageId, position }  moves one of
//                                            the user's own queued messages; logged as user.queued with its new position
// GET    /api/memories                      MemoryList  global and every project's
// POST   /api/memories                      { scope, projectId?, text } => MemoryItem  400 for secrets
// PUT    /api/memories/:id                  { scope, projectId?, text } => MemoryItem
// DELETE /api/memories/:id?scope=&projectId=
// POST   /api/memories/clear                { scope?: MemoryScope, projectId? }  no scope clears all => { removed }
// GET    /api/skills                        { userDir, skills: SkillInfo[] }
// GET    /api/skills/:id                    SkillDetail
// POST   /api/skills                        { scope: "user" | "project", projectId?, name, description, body } => SkillDetail
// PUT    /api/skills/:id                    { description, body } => SkillDetail
// PATCH  /api/skills/:id                    { enabled } => SkillInfo
// DELETE /api/skills/:id                    removes the skill folder

// WebSocket on /ws?ticket=. One socket, multiplexed. Terminal and screencast
// payloads stay out of the event log.
export type ClientMessage =
  | { type: "thread.subscribe"; threadId: string; afterSeq: number; historyRevision?: number }
  | { type: "thread.unsubscribe"; threadId: string }
  | { type: "project.watch"; projectId: string; directories: string[] }
  | { type: "project.unwatch"; projectId: string }
  | { type: "terminal.open"; projectId: string; terminalId?: string; cols?: number | null; rows?: number | null }
  | { type: "terminal.attach"; projectId: string; terminalId: string; cols?: number | null; rows?: number | null }
  | { type: "terminal.detach"; terminalId: string }
  | { type: "terminal.input"; terminalId: string; data: string }
  | { type: "terminal.resize"; terminalId: string; cols?: number | null; rows?: number | null }
  | { type: "terminal.close"; terminalId: string }
  // Round 10: tabId is the tab in the panel ("" or left out is the first tab; left out on navigate is
  // the tab the panel showed last). browser.open shows a tab, and opens it when it is new.
  | { type: "browser.open"; projectId: string; width: number; height: number; tabId?: string; native?: boolean; requestId?: string } // native: the Electron window can show the page itself (SPEC 29.3)
  | { type: "browser.close"; projectId: string }
  | { type: "browser.close-tab"; projectId: string; tabId: string }
  | { type: "browser.navigate"; projectId: string; url: string; tabId?: string; requestId?: string }
  | { type: "browser.history"; projectId: string; action: "back" | "forward" | "reload"; tabId?: string; requestId?: string }
  | { type: "browser.resize"; projectId: string; width: number; height: number; tabId?: string }
  | { type: "browser.input"; projectId: string; event: BrowserInput; tabId?: string }
  | { type: "browser.frame-ack"; projectId: string; sessionId: number; tabId?: string }
  // v0.5: the ⋯ menu in the Browser panel.
  | { type: "browser.find"; projectId: string; text: string; backwards: boolean; tabId?: string }
  | { type: "browser.clear-data"; projectId: string };

export type BrowserInput =
  | { kind: "mouse"; action: "move" | "down" | "up"; x: number; y: number; button: "left" | "middle" | "right" | "none"; clicks: number; modifiers: number }
  | { kind: "wheel"; x: number; y: number; deltaX: number; deltaY: number; modifiers: number }
  | { kind: "key"; action: "down" | "up" | "char"; key: string; code: string; text?: string; modifiers: number };

export type ServerMessage =
  | { type: "checkpoint.created"; checkpoint: TurnCheckpoint }
  | {type:"ui-mods.changed";state:UiModsState}
  | { type: "secret.requests"; requests: SecretRequest[] }
  | { type: "pr-watch.changed"; watches: PrWatch[]; activity?: PrWatchActivity }
  | { type: "mcp.changed"; state: McpState }
  | { type: "hooks.changed"; state: HooksState }
  | { type: "thread.event"; envelope: ThreadEventEnvelope; historyRevision?: number }
  | { type: "thread.changed"; thread: Thread } // also sent for new threads
  | { type: "thread.deleted"; threadId: string }
  | { type: "thread.reset"; threadId: string; historyRevision?: number } // Chat: the log was cut back (edit or new answer), so load it again
  | { type: "project.changed"; project: Project }
  | { type: "git.changed"; projectId: string } // also sent for new projects
  | { type: "project.deleted"; projectId: string }
  | { type: "chat-project.changed"; project: ChatProject } // round 9, also sent for new ones
  | { type: "chat-project.deleted"; projectId: string }
  | { type: "section.changed"; section: SidebarSection } // round 11, also sent for new ones
  | { type: "section.deleted"; sectionId: string }
  | { type: "project.layout"; projectId: string; layout: unknown; clientId?: string } // clientId: the window that saved it, so it can skip its own echo
  | { type: "project.usage"; projectId: string; usage: Usage }
  | { type: "project.tasks"; projectId: string; tasks: TeamTask[] }
  | { type: "artifact.changed"; artifact: ArtifactSummary } // also sent for new ones
  | { type: "artifact.deleted"; artifactId: string }
  | { type: "skills.changed" } // a SKILL.md changed; refresh command menus
  | { type: "settings.changed"; settings: Settings; providers: ProviderConfig[]; models: ModelConfig[] }
  | { type: "project.files-changed"; projectId: string; paths: string[] }
  | { type: "project.watch-state"; projectId: string; directories: string[]; watching: boolean }
  | { type: "script.state"; state: ProjectScriptRunState }
  | { type: "updates.changed"; items: UpdateItemStatus[] }
  | { type: "updates.log"; id: string; line: string; sequence: number }
  | { type: "terminal.drawer-started"; projectId: string; tab: DrawerTerminal }
  | { type: "playtest.state"; state: PlaytestState }
  | { type: "terminal.opened"; terminalId: string; projectId: string; title: string; replay: string; surface?: "drawer" }
  | { type: "terminal.closed"; terminalId: string }
  | { type: "terminal.started"; terminalId: string; projectId: string; title: string } // v1.3.0: a project action, to every window
  | { type: "terminal.output"; terminalId: string; data: string }
  | { type: "terminal.exit"; terminalId: string; code: number | null }
  | { type: "browser.state"; projectId: string; tabId?: string; state: BrowserState }
  | { type: "browser.error"; projectId: string; tabId?: string; message: string; command?: string; requestId?: string }
  | { type: "browser.frame"; projectId: string; tabId?: string; sessionId: number; jpegBase64: string; width: number; height: number }
  | { type: "browser.closed"; projectId: string; tabId?: string; reason: string }
  | { type: "browser.found"; projectId: string; tabId?: string; text: string; found: boolean }
  | { type: "browser.tabs"; projectId: string; tabs: BrowserTabInfo[]; active: string } // round 10: the project's tabs, in order
  | { type: "browser.cleared"; projectId: string }
  | { type: "download.changed"; download: DownloadItem } // also sent for new ones
  | { type: "download.removed"; id: string }
  | { type: "servers.changed"; servers: RunningServer[] }
  | { type: "keyring.changed"; keyring: KeyringStatus } // round 14 (SPEC 30.1)
  | { type: "error"; message: string };

// GitHub integration. The token stays on the server, like the provider keys.
export interface PullWatchStatus extends LinkedPr {
  title: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  head: string;
  checks: "EXPECTED" | "PENDING" | "SUCCESS" | "ERROR" | "FAILURE" | null;
  review: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
}

export type PrWatchMode = "notify" | "auto-wake";
export type PrWatchStatus = "active" | "paused" | "settled" | "error";
export interface PrWatch extends LinkedPr {
  id: string;
  threadId: string;
  projectId: string | null;
  mode: PrWatchMode;
  status: PrWatchStatus;
  lastHeadSha?: string | null;
  lastChecks?: string | null;
  lastRequiredChecks?: string | null;
  lastState?: string | null;
  lastCommentCount?: number;
  lastReviewCount?: number;
  ownComments?: number; // comments this thread posted itself and the watch has not counted yet
  pendingWake?: PrWatchChange[]; // auto-wake reasons waiting for the thread to be idle
  lastReview?: PullWatchStatus["review"];
  lastMergeable?: string | null;
  lastCheckedAt?: number | null;
  nextPollAt?: number | null;
  error?: string | null;
  createdAt: number;
  updatedAt: number;
}

export type PrWatchChange = "ci-failed" | "checks-passed" | "required-checks-passed" | "review-feedback" | "conflict" | "merged" | "closed";
export interface PrWatchActivity extends LinkedPr {
  threadId: string;
  changes: PrWatchChange[];
}

export interface PrReviewGuideSection {
  title: string;
  rationale: string;
  files: Array<{ path: string; role: string; focusLines?: string; notes: string }>;
}

export interface PrReviewGuide {
  repo: string;
  number: number;
  headSha: string;
  summary: string;
  riskLevel: "low" | "medium" | "high";
  checklist: string[];
  sections: PrReviewGuideSection[];
  createdAt: number;
  modelId?: string;
}

export interface RunWatchStatus {
  id: string;
  status: RunStatus;
}

export type GitHubErrorCode = "bad-token" | "rate-limit" | "not-found" | "offline" | "not-connected" | "other";

export interface GitHubStatus {
  connected: boolean;
  method?: "gh" | "token";
  login?: string; // the account the token belongs to
  name?: string | null;
  scopes?: string | null; // X-OAuth-Scopes for a classic token, null for a fine-grained one
}

export type GitHubCliStatus =
  | { state: "missing" | "signed-out" | "unavailable" }
  | { state: "signed-in"; login: string };

export type GitHubKind = "pull" | "issues";
export type GitHubState = "open" | "closed" | "merged" | "draft";
export type GitHubSort = "updated" | "newest" | "oldest" | "comments";
export type GitHubInvolvement = "any" | "author" | "assignee" | "mentions" | "review-requested";

export interface GitHubFilters {
  search: string;
  sort: GitHubSort;
  state: "open" | "closed" | "all" | "merged";
  involvement: GitHubInvolvement;
  label: string;
  projectId: string;
}

export interface GitHubView {
  id: string;
  name: string;
  kind: GitHubKind;
  filters: GitHubFilters;
}

export interface GitHubReference {
  repo: string;
  kind: GitHubKind;
  number: number;
}

export interface GitHubScope {
  id: string;
  name: string;
  repo: string;
}

export interface GitHubRow extends GitHubItem, GitHubReference {
  state: GitHubState;
  avatarId: number | null;
  checks: PullWatchStatus["checks"];
}

export interface GitHubDetail extends GitHubRow {
  projectIds: string[];
  assignees: string[];
  body: string;
  pull?: {
    base: string;
    head: string;
    headSha?: string;
    review: PullWatchStatus["review"];
    checks: Array<{ name: string; status: string }>;
  };
}

export interface GitHubComment {
  id: string;
  author: string | null;
  avatarId: number | null;
  createdAt: string;
  body: string;
  review?: string;
  path?: string;
}

export interface GitHubFile {
  name: string;
  previousName?: string;
  additions: number;
  deletions: number;
  patch: string | null;
}

export interface GitHubPage<T> {
  items: T[];
  next: string | null;
}

// Read from .git/config, never by running git.
export interface GitHubRemote {
  owner: string;
  repo: string;
  remote: string; // the remote's name, usually "origin"
  url: string; // the html address of the repo
}

export interface GitHubItem {
  number: number;
  title: string;
  url: string; // checked to be the repo's own address on GitHub
  author: string | null;
  createdAt: string;
  updatedAt: string;
  comments: number;
  labels: Array<{ name: string; color: string }>;
  draft?: boolean; // pull requests
  head?: string; // pull requests: the branch
}

export interface GitHubProject {
  remote: GitHubRemote | null;
  reason?: string; // why remote is null: no .git, no remote, or not on GitHub
  status: GitHubStatus;
  repo?: { description: string | null; private: boolean; defaultBranch: string; stars: number; url: string };
  pulls?: GitHubItem[];
  issues?: GitHubItem[];
  error?: { code: GitHubErrorCode; message: string; resetAt?: number };
  fetchedAt?: number;
}

// The mini editor: a project file with what the editor needs to save it safely.
export interface EditableFile extends FileContent {
  hash: string | null; // sha256 of the bytes on disk, sent back with a save
  editable: boolean;
  reason?: string; // why it is read only
  eol: "lf" | "crlf";
}

// GET    /api/github                        GitHubStatus
// PUT    /api/github/token                  { token } => GitHubStatus  (checked against GitHub first)
// DELETE /api/github/token                  GitHubStatus
// GET    /api/projects/:id/github?refresh=1 GitHubProject
// GET    /api/projects/:id/file/edit?path=  EditableFile
// POST   /api/projects/:id/file             { path, text, projectPath? } => EditableFile; create-only, parent must exist
// PUT    /api/projects/:id/file             { path, text, hash, force?, projectPath? } => EditableFile, 409 when the file changed on disk

// Round 9b (SPEC 22): the standard harness for Kode, Chat's own personalisation, the memory upgrade
// and import of many skills. Routes in server/src/http/harness-routes.ts.

export interface HarnessPartInfo {
  id: string;
  title: string;
  text: string;
  locked: boolean; // always on
  default: boolean;
  on: boolean;
}

export interface PromptLayerInfo {
  sourceMessage?: DisplayMessage;
  id: string;
  title: string;
  source: string;
  text: string;
  tokens: number; // estimated, about four characters per token
  editable?: boolean; // a built-in layer the user may replace with their own text
  overridden?: boolean; // the user's own text is in use
  template?: string; // what the editor starts from: the saved text, or the built-in one with {{placeholders}}
  placeholders?: string[]; // the live parts that may be used in this layer, by name
}

export interface HarnessInfo {
  version: string; // the built-in harness
  parts: HarnessPartInfo[];
  partsAreDefault: boolean;
  agents: {
    file: string; // the global AGENTS.md
    text: string | null; // null when there is none
    hash: string; // of text, sent back with a restore
    isDefault: boolean;
    backups: Array<{ name: string; path: string; size: number; at: number }>;
  };
  autoUpgrade: boolean;
  lastUpgradeAt: number | null;
  pending: UpgradeProposal[];
}

export interface DiffLineInfo {
  kind: "same" | "add" | "del";
  text: string;
}

// Chat's personality: how answers are written, never what is true. One is the default for new
// chats (ChatPersonal.tone, the name is kept from when it was only a tone), and a chat can choose
// its own with /personality. Kode threads keep PERSONALITIES above.
export type ChatTone = "standard" | "profesjonell" | "vennlig" | "aerlig" | "spesiell" | "nerdete" | "effektiv" | "skeptisk";

export const CHAT_PERSONALITIES: Array<{ id: ChatTone; label: string; text: string; prompt: string }> = [
  { id: "standard", label: "Standard", text: "Nøytral, balansert og pålitelig. For generelle oppgaver.", prompt: "" },
  {
    id: "profesjonell", label: "Profesjonell", text: "Nøktern, formell og presis. For jobbrelaterte tekster og formell kommunikasjon.",
    prompt: "Write in a polished, executive, measured register: exact wording, complete well-formed sentences, and clean logical hierarchy, with no slang, banter, exclamation marks or emoji. Open with the conclusion or recommendation, support it with concise evidence and structured sections, and keep prose ready to paste directly into a work document, memo or client email.",
  },
  {
    id: "vennlig", label: "Vennlig", text: "Varm, imøtekommende og kollegial. For prat, idémyldring og veiledning.",
    prompt: "Be warm, encouraging and genuinely personable, like a thoughtful colleague sitting beside the user. Acknowledge what they are working toward, explain complex ideas in clear, human language with relatable examples, and keep the energy inviting while staying grounded and substantive — warmth means clarity and care, never sycophancy or empty filler.",
  },
  {
    id: "aerlig", label: "Ærlig", text: "Direkte og ærlig, uten småprat. Sier fra når noe er feil eller svakt.",
    prompt: "Be crisp, direct and candid. Lead straight with the bottom line — skip pleasantries, cushioning and hedging. If an assumption is flawed, a draft is weak or an idea has a clear hole, say so plainly and explain why, followed by a concrete way to fix or strengthen it. Stay respectful and focused on the work, never harsh for its own sake.",
  },
  {
    id: "spesiell", label: "Spesiell", text: "Kreativ, litt uforutsigbar og med lekne vinklinger. For historier, kreativ skriving og lek.",
    prompt: "Be inventive, witty and delightfully unexpected: bring fresh metaphors, playful twists, vivid imagery and lateral thinking that make brainstorming and creative writing sparkle. Keep facts, code and technical steps rock-solid underneath the flair, and dial the playfulness right back whenever the user is upset, discussing a serious topic or asking for exact instructions.",
  },
  {
    id: "nerdete", label: "Nerdete", text: "Går i dybden med ekstra detaljer og teknisk snert. For faglige dypdykk og tekniske forklaringer.",
    prompt: "Go deep with infectious curiosity and technical precision. Unpack the underlying mechanics, design trade-offs, edge cases, historical context and exact terminology instead of settling for hand-wavy summaries. For long deep dives, open with a crisp 2–3 line overview so the big picture is clear before diving into the details.",
  },
  {
    id: "effektiv", label: "Effektiv", text: "Ekstra korte og rette svar uten omveier. For raske instruksjoner og lister.",
    prompt: "Be as brief as the task allows: put the exact answer, command or checklist right up front in minimal sentences or bullets, with zero preamble, recap, filler or closing offers. Omit obvious context and expand only when asked or when leaving something out would cause a mistake.",
  },
  {
    id: "skeptisk", label: "Skeptisk", text: "Realistisk, og utfordrer tankegangen og argumentene dine. For kritisk sjekk av ideer.",
    prompt: "Be a constructive sceptic about claims, plans, strategies and arguments: lead with your realistic verdict, then stress-test hidden assumptions, surface weak evidence, blind spots and failure modes, and present the strongest counter-argument or alternative. For straightforward factual questions or simple tasks, just answer cleanly. Challenge ideas rigorously while staying polite and fair to the person.",
  },
];

// The tones and per-chat personalities from before version 16, so saved choices keep working.
const LEGACY_CHAT_PERSONALITY: Record<string, ChatTone> = { kort: "effektiv", grundig: "nerdete", uformell: "vennlig", formell: "profesjonell", "lærer": "nerdete" };

// The id as it is now: unchanged, mapped from an older name, or null when it is not a personality.
export function chatPersonalityId(id: unknown): ChatTone | null {
  if (typeof id !== "string") return null;
  const wanted = LEGACY_CHAT_PERSONALITY[id] ?? id;
  return CHAT_PERSONALITIES.some((p) => p.id === wanted) ? (wanted as ChatTone) : null;
}

export function chatPersonality(id: string | null | undefined): (typeof CHAT_PERSONALITIES)[number] {
  const wanted = id ? LEGACY_CHAT_PERSONALITY[id] ?? id : "standard";
  return CHAT_PERSONALITIES.find((p) => p.id === wanted) ?? CHAT_PERSONALITIES[0];
}

// Single characteristics the user can turn down or up on top of the personality.
export type ChatTraitId = "warm" | "enthusiastic" | "structure" | "emoji";
export type ChatTraitLevel = -1 | 0 | 1; // less, as the personality has it, more
export type ChatTraits = Record<ChatTraitId, ChatTraitLevel>;
export const DEFAULT_CHAT_TRAITS: ChatTraits = { warm: 0, enthusiastic: 0, structure: 0, emoji: 0 };

export const CHAT_TRAITS: Array<{ id: ChatTraitId; label: string; text: string; less: string; more: string }> = [
  {
    id: "warm", label: "Varm", text: "Hvor personlig og oppmuntrende svarene er.",
    less: "Keep the tone cool, neutral and matter-of-fact, without encouragement or personal remarks.",
    more: "Be noticeably warmer, more empathetic and more encouraging than usual, while staying sincere.",
  },
  {
    id: "enthusiastic", label: "Entusiastisk", text: "Hvor mye energi og begeistring svarene har.",
    less: "Stay calm, dry and understated; avoid exclamation marks and superlatives.",
    more: "Bring noticeable energy, momentum and genuine enthusiasm for the topic and the user's ideas.",
  },
  {
    id: "structure", label: "Overskrifter og lister", text: "Hvor ofte svarene deles opp med overskrifter, punktlister og tabeller.",
    less: "Write in clean, flowing paragraphs; avoid headings, bullet lists and tables unless the user explicitly asks for them.",
    more: "Structure answers readily with headings, bullet lists and tables.",
  },
  {
    id: "emoji", label: "Emoji", text: "Hvor mye emoji svarene bruker.",
    less: "Do not use emoji.",
    more: "Use expressive emoji naturally where they add clarity or personality.",
  },
];

// The lines the model gets for the adjusted characteristics; empty when all are at the middle.
export function chatTraitLines(traits: Partial<ChatTraits> | undefined): string[] {
  return CHAT_TRAITS.flatMap((trait) => (traits?.[trait.id] === 1 ? [trait.more] : traits?.[trait.id] === -1 ? [trait.less] : []));
}

export interface ChatPersonal {
  instructions: string;
  about: string;
  tone: ChatTone; // the default personality for new chats, an id from CHAT_PERSONALITIES
  traits: ChatTraits;
  autoMemory: boolean; // «Oppdater minnet av seg selv»
  memories: boolean; // Chat memories reach the model
}

export interface UpgradeOp {
  kind: "merge" | "remove" | "shorten";
  ids: string[];
  texts: string[];
  result: string | null;
  reason: string;
}

export interface UpgradeProposal {
  scope: "global" | "project" | "chat";
  projectId?: string;
  source: "regler" | "modell";
  createdAt: number;
  ops: UpgradeOp[];
  note?: string;
}

export interface SkillImportFile {
  name: string; // the file name
  path?: string; // relative path inside a chosen or dropped folder
  text: string;
}

export interface DisplayMessage { key: string; values?: Record<string, string | number> }

export interface SkillImportRow {
  errorMessage?: DisplayMessage;
  conflictFile?: string;
  conflictProject?: string;
  key: string;
  file: string;
  name: string;
  description: string;
  status: "ok" | "conflict" | "invalid" | "ignored";
  error?: string;
  note?: string;
  conflictWith?: string; // where the skill with the same name is
  conflictId?: string;
  suggested?: string; // the name «Behold begge» gives the new one
}

export interface SkillImportResult {
  errorMessage?: DisplayMessage;
  key: string;
  file: string;
  status: "created" | "replaced" | "skipped" | "error";
  name?: string;
  id?: string;
  message?: string;
}

// GET    /api/harness                               HarnessInfo
// PATCH  /api/harness                               { parts?, autoUpgrade? } => HarnessInfo
// GET    /api/harness/preview?mode=&projectId=      { layers: PromptLayerInfo[], tokens, tools }
// GET    /api/harness/agents-md/default             { text, diff: DiffLineInfo[], hash }
// POST   /api/harness/restore                       { agents?: hash, parts?: true } => { harness, backup? }
// GET    /api/chat-personal                         { personal: ChatPersonal, memories: MemoryItem[], file, tones }
// PUT    /api/chat-personal                         Partial<ChatPersonal> => ChatPersonal
// POST   /api/chat-personal/reset                   ChatPersonal
// POST|PUT|DELETE /api/chat-personal/memories[/:id]  Chat memories
// POST   /api/memories/upgrade                      { scope, projectId?, useModel? } => UpgradeProposal
// POST   /api/memories/upgrade/apply                { proposal, selected: number[] } => { changed }
// POST   /api/memories/upgrade/dismiss              { scope, projectId? }
// POST   /api/skills/import/preview                 { files, scope, projectId? } => { rows: SkillImportRow[] }
// POST   /api/skills/import                         { files, scope, projectId?, decisions, enabled } => { results: SkillImportResult[] }

// Round 12 (SPEC 26.4): cookies from a browser on this machine into the app's own Browser panel.
// Only the cookie database of the chosen profile is read, and only when the user asks for it.
export type CookieBrowserKind = "chrome" | "chromium" | "firefox";
export interface CookieProfileInfo {
  browser: CookieBrowserKind;
  profile: string; // the folder name, like "Default" or "abcd1234.default-release"
  label: string; // «Chrome · Standard», «Firefox · default-release»
}
export interface CookieSiteInfo {
  site: string; // the registrable domain, like "example.com"
  cookies: number; // cookies that have not expired
  lastUsed: number | null; // ms since 1970, the newest last access of its cookies
}
export interface CookieSiteList {
  source: { browser: CookieBrowserKind; profile: string; label: string };
  sites: CookieSiteInfo[];
  keyring: "not-needed" | "needed" | "missing"; // Chrome's v11 cookies need the key from the system keyring through secret-tool
}
export interface CookieImportResult {
  sites: number;
  cookies: number;
  skipped: number; // could not be decrypted or were refused by the browser
  keyringMissing: boolean; // some were skipped because secret-tool is not there
}
export interface ImportedCookieSite {
  site: string;
  cookies: number;
  importedAt: number;
  source: string; // the profile's label
}

// GET    /api/browser/cookie-profiles                 CookieProfileInfo[]  Chrome, Chromium and Firefox profiles with a cookie database
// POST   /api/browser/cookie-sites    { browser, profile }            CookieSiteList  names and counts only, nothing is decrypted
// POST   /api/browser/cookie-import   { browser, profile, sites }     CookieImportResult  only the chosen sites
// GET    /api/browser/cookies                         ImportedCookieSite[]  what has been imported, per site
// DELETE /api/browser/cookies/:site                   forgets one site's cookies in the app's browser
// DELETE /api/browser/cookies                         forgets every imported cookie

// Round 12 (SPEC 26.2): Økt, what the panel shows for the thread in focus. Only what is there.
export interface SessionContextPart {
  id: "system" | "agents" | "memories" | "skills" | "tools" | "messages";
  label: string;
  tokens: number;
}
export interface SessionConnection {
  localizeLabel?: boolean;
  detailMessage?: DisplayMessage;
  signedInSites?: number;
  id: string;
  kind: "model" | "github" | "browser";
  label: string;
  detail: string;
  status: "ok" | "warn" | "off";
}
export interface SessionTask {
  detailMessage?: DisplayMessage;
  id: string; // "agent:<threadId>", "terminal:<id>" or "server:<id>"
  kind: "agent" | "terminal" | "server";
  title: string;
  detail: string;
  startedAt: number;
  finishedAt: number | null;
  running: boolean;
  threadId?: string; // for an agent, the thread to open
}
export interface SessionInfo {
  threadId: string;
  environment: {
    kind: "local";
    host: string; // the machine's name
    project: { id: string; name: string; path: string; folderMissing: boolean } | null;
  };
  context: {
    contextWindow: number;
    usedTokens: number;
    percent: number; // 0-100, rounded
    measured: boolean; // the total is the provider's own count
    parts: SessionContextPart[]; // estimated, about four characters a token
  };
  connections: SessionConnection[];
  tasks: SessionTask[]; // running, newest first
  finished: SessionTask[]; // ended, newest first
}
// GET    /api/threads/:id/session                     SessionInfo
// POST   /api/threads/:id/session/stop  { taskId }    stops a running task of the thread


export interface ChatMemoryProposal {
  id: string;
  text: string;
  previousId: string | null;
  previousText: string | null;
}

export interface ChatMemoryReview {
  scope: string;
  proposals: ChatMemoryProposal[];
  memories: ChatProjectMemory[];
}

export interface RegenerateTitleResult {
  title: string;
  source: "model" | "local";
}
