import { createSignal } from "solid-js";
import type { DiffScope, InlineDiffComment } from "../../../shared/protocol";
import { t } from "../lib/i18n";

export type InlineDiffEditor = Omit<InlineDiffComment, "id"> & { id?: string; anchorLine: number };
export type ReviewComment = InlineDiffComment & { context: string; scope: DiffScope; reviewPath: string };
export interface ReviewDraft {
  comments: ReviewComment[];
  editor?: { context: string; value: InlineDiffEditor };
}

const empty: ReviewDraft = { comments: [] };
const [drafts, setDrafts] = createSignal<Record<string, ReviewDraft>>({});
export const [sendingReviews, setSendingReviews] = createSignal<ReadonlySet<string>>(new Set());

export function reviewDraft(key: string): ReviewDraft {
  const cached = drafts()[key];
  if (cached) return cached;
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (stored && Array.isArray(stored.comments)) return stored;
  } catch { /* Storage can be unavailable. */ }
  return empty;
}

export function updateReviewDraft(key: string, update: (draft: ReviewDraft) => ReviewDraft): void {
  const value = update(reviewDraft(key));
  setDrafts({ ...drafts(), [key]: value });
  try {
    if (value.comments.length || value.editor) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch { /* Keep the in-memory draft if storage is unavailable. */ }
}

export function lineLabel(start: number, end: number): string {
  return start === end ? `L${start}` : `L${start}–L${end}`;
}

export function commentSide(side: InlineDiffComment["side"]): string {
  return side === "old" ? t("Før endringen") : t("Etter endringen");
}

export function diffScopeLabel(scope: DiffScope): string {
  switch (scope) {
    case "turn": return t("Tur");
    case "working": return t("Arbeidsmappe");
    case "branch": return t("Gren");
  }
}

export function shortDiffSnippet(lines: string[], first: number, last: number): string {
  const snippet = lines.slice(first - 1, Math.min(last, first + 5)).join("\n");
  return snippet.length > 400 || last - first >= 6 ? `${snippet.slice(0, 400)}…` : snippet;
}

function fence(text: string, minimum: number): string {
  return "`".repeat(Math.max(minimum, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)));
}

export function formatDiffReview(comments: ReviewComment[]): string {
  const groups = Map.groupBy(comments, (entry) => entry.reviewPath);
  const sections = [`## ${t("Kodegjennomgang")}`];
  for (const [path, notes] of groups) {
    const name = path.replaceAll("\n", "\\n").replaceAll("\r", "\\r");
    const ticks = fence(name, 1);
    const pad = name.startsWith("`") || name.endsWith("`") || (name.startsWith(" ") && name.endsWith(" ")) ? " " : "";
    sections.push(`### ${ticks}${pad}${name}${pad}${ticks}`);
    for (const note of notes) {
      sections.push(`**${lineLabel(note.startLine, note.endLine)} · ${commentSide(note.side)} · ${diffScopeLabel(note.scope)}**`);
      if (note.snippet) {
        const block = fence(note.snippet, 3);
        sections.push(`${block}\n${note.snippet}\n${block}`);
      }
      sections.push(note.body);
    }
  }
  return sections.join("\n\n");
}
