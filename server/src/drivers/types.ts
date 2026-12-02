import type {
  AcpPlanEntry, AcpSessionState, AcpToolDetail, ApprovalDecision, ApprovalPreview, Attachment, DriverAvailability,
  DriverCapabilities, EngineKind, PermissionMode, DriverSetupStatus, DriverUsageDelta, ReasoningEffort,
  SecretFieldSpec, ToolStatus, Usage,
} from "../../../shared/protocol.ts";
import type { UserInputResult, UserQuestion } from "../../../shared/user-input.ts";
import type { ImageData, Message } from "../providers/types.ts";

export interface DriverPrompt {
  messageId: string;
  text: string;
  attachments?: readonly Attachment[];
  images?: ReadonlyArray<{ name: string; image: ImageData }>;
}

export interface DriverTurnRequest extends DriverPrompt {
  threadId: string;
  turnId: string;
  runId: string;
  projectId: string | null;
  cwd: string;
  modelId: string | null;
  reasoning: ReasoningEffort | null;
  planMode: boolean;
  permissionMode: PermissionMode;
  externalSessionId: string | null;
  /** Prior SQLite history. A resumed session can use its own history instead. */
  history: readonly Message[];
}

export interface DriverToolStart {
  /** An ID unique within this turn. Subsequent events address the tool by this ID. */
  id: string;
  name: string;
  summary?: string;
  input?: unknown;
  status?: Extract<ToolStatus, "pending" | "awaiting-approval" | "running">;
}

export interface DriverToolFinish {
  id: string;
  status: Extract<ToolStatus, "done" | "error" | "denied" | "cancelled">;
  result?: string;
}

export interface DriverSecretRequest {
  label: string;
  reason: string;
  placeholder?: string;
  url?: string;
  fields?: SecretFieldSpec[];
}

export type DriverSecretResult =
  | { ok: true; file: string; hint: string }
  | { ok: true; files: Record<string, string>; hint: string }
  | { ok: false; cancelled: true };

export interface DriverEventSink {
  onTextDelta(text: string): void;
  onThinkingDelta(text: string): void;
  onToolStart(tool: DriverToolStart): void;
  onToolDetail?(id: string, detail: AcpToolDetail, title?: string): void;
  onToolOutput(id: string, text: string): void;
  onToolFinish(tool: DriverToolFinish): void;
  /** Run-scoped status shown as a standalone notice. */
  onNotice?(text: string): void;
  onPlanUpdate(plan: string | null): void;
  onPlanEntries?(entries: AcpPlanEntry[] | null): void;
  onSessionState?(patch: Partial<Omit<AcpSessionState, "threadId" | "engineId" | "updatedAt">>): void;
  onStopReason?(reason: "end_turn" | "max_tokens" | "max_turn_requests" | "refusal" | "cancelled"): void;
  /**
   * Incremental tokens/cost for this turn segment, with the current context size. delta is the
   * agent's own split of the same step (cache, model, reported cost) for the Bruk tab; a context-only
   * update has none.
   */
  onUsage(usage: Usage, delta?: DriverUsageDelta): void;
  /** An approval is scoped to the current invocation. Drivers own any persistent permission policy. */
  onRequestApproval(input: { callId: string; title: string; detail: string; preview?: ApprovalPreview; canAllowAlways?: boolean }): Promise<ApprovalDecision | "cancelled">;
  onRequestUserInput(input: { callId: string; questions: UserQuestion[] }): Promise<UserInputResult>;
  /** Returns private temporary paths valid through turn completion. */
  onRequestSecret(input: DriverSecretRequest): Promise<DriverSecretResult>;
  onExternalSessionId(id: string | null): void;
  /** Records a terminal turn failure. The driver still settles startTurn when its work has stopped. */
  onError(error: Error): void;
  /**
   * Secret values the driver knows, such as credentials in the agent's environment. The run masks
   * them in every later event, including text and tool output split across chunks.
   */
  onSecretValues?(values: readonly string[]): void;
}

export interface DriverTurnResult {
  externalSessionId?: string | null;
}

export interface AgentDriver {
  readonly id: string;
  readonly kind: EngineKind;
  readonly name: string;
  readonly description?: string;
  readonly capabilities: DriverCapabilities;
  discover(signal: AbortSignal): Promise<DriverAvailability>;
  /** Settle only after all work for this run has stopped, including when signal is aborted. */
  startTurn(request: DriverTurnRequest, sink: DriverEventSink, signal: AbortSignal): Promise<DriverTurnResult>;
  /** Resolve after the active run accepts the message, or reject to leave it in the queue. */
  steer?(threadId: string, prompt: DriverPrompt, signal: AbortSignal): Promise<void>;
  /** Optional protocol-level cancellation in addition to the startTurn abort signal. */
  cancel?(threadId: string): Promise<void>;
  /** Stops processes no turn is using, so a harness update takes effect on the next turn. */
  closeIdleSessions?(): Promise<void>;
  /** Step 3 of setup: start the agent without a conversation and list its models. */
  verify?(signal: AbortSignal): Promise<DriverVerification>;
  /** Forget an auth failure a turn reported, after the user signed in again. */
  clearAuthState?(): void;
  sessionInfo?(threadId: string): { pid?: number; startedAt?: number; busy: boolean } | undefined;
  /** Close the live process while keeping externalSessionId for resume on next turn. */
  restartSession?(threadId: string): Promise<void>;
  setMode?(threadId: string, modeId: string, signal: AbortSignal): Promise<void>;
  close(): void | Promise<void>;
}

export interface DriverVerification {
  ok: boolean;
  modelCount: number;
  version?: string | null;
  /** The agent asked for a login. Setup goes back to step 2. */
  needsAuth?: boolean;
  error?: string;
}

export type { DriverSetupStatus };
