import type { AcpToolKind, ApprovalOption, ApprovalPreview } from "../../../shared/acp-session.ts";
import type { ApprovalDecision } from "../../../shared/protocol.ts";

export interface ApprovalButtonSpec {
  decision: ApprovalDecision;
  label: string;
  key: string;
  title?: string;
  primary?: boolean;
}

export function approvalButtons(preview: ApprovalPreview | undefined, canAllowAlways: boolean): ApprovalButtonSpec[] {
  const option = (kind: ApprovalOption["kind"]) => preview?.options.find((entry) => entry.kind === kind);
  const always = option("allow_always");
  const buttons: ApprovalButtonSpec[] = [
    { decision: "deny", label: "Avslå", key: "Esc", title: option("reject_once")?.label },
  ];
  if (canAllowAlways || always) {
    buttons.push({ decision: "allow-always", label: "Tillat alltid i denne økten", key: "A", title: always?.label });
  }
  buttons.push({ decision: "allow", label: "Tillat én gang", key: "Enter", title: option("allow_once")?.label, primary: true });
  return buttons;
}

const HEADLINE_COMMAND_CHARS = 72;

/** The first line of a command, cut to fit the headline. What is left out ends in an ellipsis and has its own block. */
function commandLine(command: string): string {
  const text = command.trim();
  const line = text.split(/\r?\n/, 1)[0].trimEnd();
  if (line.length > HEADLINE_COMMAND_CHARS) return `${line.slice(0, HEADLINE_COMMAND_CHARS - 1).trimEnd()}…`;
  return line === text ? line : `${line} …`;
}

/** A short one-line command is already whole in the headline, so the block would only repeat it. */
export function commandNeedsBlock(command: string | undefined): boolean {
  return !!command?.trim() && commandLine(command) !== command.trim();
}

export function approvalHeadline(preview: ApprovalPreview | undefined): { kind: AcpToolKind; verb: string; target?: string } {
  const kind = preview?.toolKind ?? "other";
  const path = preview?.locations[0]?.path || preview?.diff?.path;
  if (kind === "execute") {
    const target = (preview?.command && commandLine(preview.command)) || path;
    if (target) return { kind, verb: "Vil kjøre {target}", target };
  }
  if (kind === "fetch") {
    const target = path || preview?.command;
    if (target) return { kind, verb: "Vil hente {target}", target };
  }
  if (path) {
    switch (kind) {
      case "edit":
        return { kind, verb: preview?.diff?.oldText === null ? "Vil opprette {target}" : "Vil redigere {target}", target: path };
      case "move":
        return { kind, verb: "Vil flytte {target}", target: path };
      case "delete":
        return { kind, verb: "Vil slette {target}", target: path };
      case "read":
        return { kind, verb: "Vil lese {target}", target: path };
    }
  }
  return { kind, verb: "Vil bruke et verktøy" };
}

export function shouldHandleApprovalShortcut(
  event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  ctx: { cardFocused: boolean; textareaHasText: boolean; isNewestPending: boolean },
): ApprovalDecision | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (!ctx.cardFocused && (!ctx.isNewestPending || ctx.textareaHasText)) return null;
  switch (event.key) {
    case "Enter": return "allow";
    case "Escape": return "deny";
    case "a":
    // A letter typed in the empty message field starts a message. It never grants a session-wide
    // permission: A works only with the focus on the card itself.
    case "A": return ctx.cardFocused ? "allow-always" : null;
    default: return null;
  }
}
