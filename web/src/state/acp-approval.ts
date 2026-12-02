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
    { decision: "deny", label: "Avvis", key: "Esc", title: option("reject_once")?.label },
  ];
  if (canAllowAlways || always) {
    buttons.push({ decision: "allow-always", label: "Tillat alltid i denne økten", key: "A", title: always?.label });
  }
  buttons.push({ decision: "allow", label: "Tillat én gang", key: "Enter", title: option("allow_once")?.label, primary: true });
  return buttons;
}

export function approvalHeadline(preview: ApprovalPreview | undefined): { kind: AcpToolKind; verb: string; target?: string } {
  const kind = preview?.toolKind ?? "other";
  const path = preview?.locations[0]?.path || preview?.diff?.path;
  if (kind === "execute") {
    const target = preview?.command || path;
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
        return { kind, verb: "Vil redigere {target}", target: path };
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
    case "A": return "allow-always";
    default: return null;
  }
}
