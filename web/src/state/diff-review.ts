import { createSignal } from "solid-js";
import type { DiffScope, InlineDiffComment } from "../../../shared/protocol";
import { t } from "../lib/i18n";

export type InlineDiffEditor = Omit<InlineDiffComment, "id"> & { id?: string; anchorLine: number };
export type ReviewComment = InlineDiffComment & { context: string; scope: DiffScope; reviewPath: string };
export interface ReviewEditor {
  context: string;
  scope: DiffScope;
  reviewPath: string;
  value: InlineDiffEditor;
}
export interface ReviewDraft {
  comments: ReviewComment[];
  editor?: ReviewEditor;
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

// One editor is open at a time. Opening it on another line keeps the text of the one it replaces
// as a comment, so a note that was typed but not saved is never dropped.
export function openReviewEditor(draft: ReviewDraft, editor: ReviewEditor): ReviewDraft {
  const open = draft.editor;
  const body = open?.value.body.trim();
  const target = ({ context, value }: ReviewEditor) => JSON.stringify([context, value.id, value.path, value.side, value.anchorLine]);
  if (!open || !body || target(open) === target(editor)) return { ...draft, editor };
  const { id, anchorLine: _anchor, ...comment } = open.value;
  return {
    comments: id
      ? draft.comments.map((entry) => entry.id === id ? { ...entry, body } : entry)
      : [...draft.comments, { ...comment, body, id: crypto.randomUUID(), context: open.context, scope: open.scope, reviewPath: open.reviewPath }],
    editor,
  };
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
