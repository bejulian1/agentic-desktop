import type { AcpToolDetail } from "../../../shared/protocol.ts";

interface ToolDetailRow {
  acp?: AcpToolDetail;
  input: unknown;
  summary: string;
  touch(): void;
}

// The step projection carries input. Keep the detail alongside it without changing the raw JSON.
const detailsByInput = new WeakMap<object, AcpToolDetail>();

export function acpDetailForInput(input: unknown): AcpToolDetail | undefined {
  return input !== null && typeof input === "object" ? detailsByInput.get(input) : undefined;
}

function copyInput(input: unknown): object {
  if (Array.isArray(input)) return input.slice();
  if (input !== null && typeof input === "object") return { ...input };
  return { toJSON: () => input };
}

export function applyToolDetail(
  row: ToolDetailRow | undefined,
  event: { title?: string; detail: AcpToolDetail },
): void {
  if (!row) return;
  row.acp = event.detail;
  const current = row.input;
  const input = current !== null && typeof current === "object" && detailsByInput.has(current) ? current : copyInput(current);
  detailsByInput.set(input, event.detail);
  row.input = input;
  if (event.title?.trim()) row.summary = event.title;
  row.touch();
}
