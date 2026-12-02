// Shared ACP & Pi session runtime contracts for server and web.

export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

export interface AcpLocation {
  /** Project-relative path when inside the thread cwd, otherwise normalized path. */
  path: string;
  line?: number;
}

export interface AcpDiff {
  path: string;
  oldText: string | null;
  newText: string;
  truncated?: boolean;
}

export interface AcpToolDetail {
  kind: AcpToolKind;
  locations: AcpLocation[];
  diffs: AcpDiff[];
  terminalIds: string[];
  command?: string;
  exitCode?: number | null;
}

export type AcpPlanStatus = "pending" | "in_progress" | "completed";

export interface AcpPlanEntry {
  content: string;
  status: AcpPlanStatus;
  priority?: "high" | "medium" | "low";
}

export interface AcpSlashCommand {
  name: string;
  description: string;
  hint?: string;
  source: "agent" | "pi";
}

export interface AcpSessionMode {
  id: string;
  name: string;
  description?: string;
}

export type AcpSessionPhase =
  | "idle"
  | "starting"
  | "loading"
  | "running"
  | "cancelling"
  | "crashed"
  | "closed";

export interface AcpSessionState {
  threadId: string;
  engineId: string;
  phase: AcpSessionPhase;
  sessionId: string | null;
  resumed: boolean;
  title?: string;
  modes: AcpSessionMode[];
  currentModeId: string | null;
  commands: AcpSlashCommand[];
  context: { used: number; size: number } | null;
  pid?: number;
  startedAt?: number;
  updatedAt: number;
}

export type DriverFailureKind =
  | "auth"
  | "not-installed"
  | "crashed"
  | "protocol"
  | "timeout"
  | "refused"
  | "max-tokens"
  | "agent-cancelled"
  | "busy"
  | "usage-limit"
  | "unknown";

export interface DriverFailure {
  kind: DriverFailureKind;
  /** Norwegian source text (also usable as a t() key on the web). */
  message: string;
  /** Redacted stderr tail or agent error detail, bounded to <= 2000 chars. */
  detail?: string;
  retryable: boolean;
  action?: "login" | "setup" | "restart" | "retry" | "new-session";
}

export interface ApprovalOption {
  id: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
  label: string;
}

export interface ApprovalPreview {
  toolKind: AcpToolKind;
  locations: AcpLocation[];
  diff?: AcpDiff;
  command?: string;
  cwd?: string;
  options: ApprovalOption[];
}
