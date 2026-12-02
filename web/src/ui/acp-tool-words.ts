import type { AcpDiff, AcpToolDetail, AcpToolKind } from "../../../shared/protocol.ts";
import { lineDiff } from "../../../shared/line-diff.ts";
import { t } from "../lib/i18n.ts";
import type { StepFacts, StepKind, StepWords } from "./step-words.ts";

export const ACP_KINDS = ["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"] as const;

const STEP_KINDS = {
  read: "read", edit: "edit", delete: "delete", move: "edit", search: "search",
  execute: "command", think: "plan", fetch: "web", switch_mode: "other", other: "other",
} satisfies Record<AcpToolKind, StepKind>;

export function isAcpTool(tool: string): boolean {
  const kind = tool.startsWith("acp.") ? tool.slice(4) : tool;
  return Object.hasOwn(STEP_KINDS, kind) && tool !== "other";
}

function toolKind(facts: StepFacts, detail?: AcpToolDetail): AcpToolKind {
  if (detail) return detail.kind;
  if (!isAcpTool(facts.tool)) return "other";
  return (facts.tool.startsWith("acp.") ? facts.tool.slice(4) : facts.tool) as AcpToolKind;
}

export function acpStepKind(facts: StepFacts, detail = facts.acp): StepKind {
  const kind = toolKind(facts, detail);
  if (kind === "edit" && detail?.diffs.length && detail.diffs.every(diff => diff.oldText === null)) return "create";
  return STEP_KINDS[kind];
}

function toolVerb(kind: AcpToolKind, step: StepKind): string {
  switch (kind) {
    case "read": return t("Leste");
    case "edit": return step === "create" ? t("Opprettet") : t("Redigerte");
    case "delete": return t("Slettet");
    case "move": return t("Flyttet");
    case "search": return t("Søkte");
    case "execute": return t("Kjørte");
    case "think": return t("Tenkte");
    case "fetch": return t("Hentet");
    case "switch_mode": return t("Byttet modus");
    case "other": return t("Brukte verktøy");
  }
}

export function acpFileDiff(diff: AcpDiff) {
  const { lines } = lineDiff(diff.oldText, diff.newText);
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.kind === "add") additions++;
    if (line.kind === "del") deletions++;
  }
  return { lines, additions, deletions };
}

type ChangeCounts = Pick<ReturnType<typeof acpFileDiff>, "additions" | "deletions">;

export function acpDiffTotals(files: ChangeCounts[]): ChangeCounts {
  return files.reduce(({ additions, deletions }, file) => ({
    additions: additions + file.additions,
    deletions: deletions + file.deletions,
  }), { additions: 0, deletions: 0 });
}

function toolResult(detail: AcpToolDetail | undefined): string {
  if (!detail) return "";
  if (detail.diffs.length) {
    const { additions, deletions } = acpDiffTotals(detail.diffs.map(acpFileDiff));
    return `+${additions} −${deletions}`;
  }
  if (detail.exitCode != null && detail.exitCode !== 0) return t("kode {code}", { code: detail.exitCode });
  if (detail.locations.length > 1) return t("{count} filer", { count: detail.locations.length });
  return "";
}

export function acpStepWords(facts: StepFacts, detail = facts.acp): StepWords {
  const verb = toolVerb(toolKind(facts, detail), acpStepKind(facts, detail));
  const code = detail?.locations[0]?.path || detail?.command || detail?.diffs[0]?.path;
  const target = code || facts.summary;
  return {
    phrase: target ? t("{verb} {target}", { verb }) : verb,
    target,
    mono: Boolean(code),
    result: toolResult(detail),
  };
}
