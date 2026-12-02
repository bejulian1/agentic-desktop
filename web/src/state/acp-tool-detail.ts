import type { AcpToolDetail } from "../../../shared/protocol";
import type { ToolRow } from "./thread-model";

export function applyToolDetail(
  row: ToolRow | undefined,
  event: { title?: string; detail: AcpToolDetail },
): void {
  if (!row) return;
  row.acp = event.detail;
  if (event.title !== undefined) row.summary = event.title;
  row.touch();
}
