import type { AcpToolDetail } from "../../../shared/protocol.ts";

interface ToolDetailRow {
  acp?: AcpToolDetail;
  summary: string;
  touch(): void;
}

export function applyToolDetail(
  row: ToolDetailRow | undefined,
  event: { title?: string; detail: AcpToolDetail },
): void {
  if (!row) return;
  row.acp = event.detail;
  if (event.title?.trim()) row.summary = event.title;
  row.touch();
}
