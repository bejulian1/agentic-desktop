import type {
  ApprovalDecision, Attachment, DriverAvailability, DriverCapabilities, EngineKind, PermissionMode,
  ReasoningEffort, SecretFieldSpec, ToolStatus, Usage,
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
  onToolOutput(id: string, text: string): void;
  onToolFinish(tool: DriverToolFinish): void;
  /** Run-scoped status shown as a standalone notice. */
  onNotice?(text: string): void;
  onPlanUpdate(plan: string | null): void;
  /** Incremental tokens/cost for this turn segment, with the current context size. */
  onUsage(usage: Usage): void;
  /** An approval is scoped to the current invocation. Drivers own any persistent permission policy. */
  onRequestApproval(input: { callId: string; title: string; detail: string }): Promise<ApprovalDecision | "cancelled">;
  onRequestUserInput(input: { callId: string; questions: UserQuestion[] }): Promise<UserInputResult>;
  /** Returns private temporary paths valid through turn completion. */
  onRequestSecret(input: DriverSecretRequest): Promise<DriverSecretResult>;
  onExternalSessionId(id: string | null): void;
  /** Records a terminal turn failure. The driver still settles startTurn when its work has stopped. */
  onError(error: Error): void;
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
  close(): void | Promise<void>;
}
