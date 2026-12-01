// Shared stacked and side-by-side diff renderer with word-level highlights and narrow-width fallback.
import { t } from "../lib/i18n";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { splitDiffRows, stackedDiffSpans, type DiffLine, type InlineSpan } from "../lib/diff";
import { app } from "../state/app";
import { commentSide, lineLabel, shortDiffSnippet, type InlineDiffEditor } from "../state/diff-review";
import type { DiffLayout, InlineDiffComment } from "../../../shared/protocol";
import { IconPencil, IconPlus, IconTrash } from "./icons";

export const SPLIT_MIN_WIDTH = 520;

function SpanText(props: { text: string; spans?: InlineSpan[]; kind: "add" | "del" | "same" }) {
  return (
    <Show when={props.spans && props.kind !== "same"} fallback={<>{props.text}</>}>
      <For each={props.spans!}>
        {(span) =>
          span.changed ? (
            <mark class={props.kind === "add" ? "diff-word-add" : "diff-word-del"}>{span.text}</mark>
          ) : (
            <>{span.text}</>
          )
        }
      </For>
    </Show>
  );
}

// Tracks whether a container is wide enough for side-by-side diffs.
export function useEffectiveDiffLayout(container: () => HTMLElement | undefined, requested?: () => DiffLayout): () => { layout: DiffLayout; autoStacked: boolean } {
  const [width, setWidth] = createSignal(SPLIT_MIN_WIDTH);
  onMount(() => {
    const el = container();
    if (!el) return;
    const measure = () => {
      const next = el.clientWidth;
      if (next > 0) setWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });
  return createMemo(() => {
    const want = requested ? requested() : (app.settings.diffLayout ?? "stacked");
    if (want === "split" && width() < SPLIT_MIN_WIDTH) return { layout: "stacked" as DiffLayout, autoStacked: true };
    return { layout: want, autoStacked: false };
  });
}

export function DiffBlock(props: {
  items: Array<DiffLine | { kind: "skip"; count: number }>;
  layout?: DiffLayout;
  ignoreWhitespace?: boolean;
  showLineNumbers?: boolean;
  class?: string;
  filePath?: string;
  comments?: InlineDiffComment[];
  onAddComment?: (comment: Omit<InlineDiffComment, "id">) => void;
  onUpdateComment?: (id: string, body: string) => void;
  onDeleteComment?: (id: string) => void;
  editor?: InlineDiffEditor;
  onEditorChange?: (editor?: InlineDiffEditor) => void;
  getSnippet?: (side: InlineDiffComment["side"], start: number, end: number) => string;
}) {
  let host!: HTMLDivElement;
  const effective = useEffectiveDiffLayout(() => host, props.layout ? () => props.layout! : undefined);
  const showNumbers = () => props.showLineNumbers !== false;
  const ignoreWs = () => props.ignoreWhitespace ?? (app.settings.diffIgnoreWhitespace === true);
  const splitRows = createMemo(() => effective().layout === "split" ? splitDiffRows(props.items, { ignoreWhitespace: ignoreWs() }) : []);
  const stackedSpans = createMemo(() => effective().layout === "stacked" ? stackedDiffSpans(props.items, { ignoreWhitespace: ignoreWs() }) : new Map<number, InlineSpan[]>());
  const [localEditor, setLocalEditor] = createSignal<InlineDiffEditor>();
  const canComment = () => Boolean(props.onAddComment && props.filePath);
  const editor = () => props.onEditorChange ? props.editor : localEditor();
  const changeEditor = (value?: InlineDiffEditor) => {
    if (props.onEditorChange) props.onEditorChange(value);
    else setLocalEditor(value);
  };
  const commentsByLine = createMemo(() => Map.groupBy(props.comments ?? [], (comment) => `${comment.side}:${comment.endLine}`));
  const hasAnnotation = (side: InlineDiffComment["side"], line?: number) => line !== undefined
    && (commentsByLine().has(`${side}:${line}`) || (editor()?.side === side && editor()?.endLine === line));

  const selectLine = (side: InlineDiffComment["side"], line: number, shift: boolean) => {
    const path = props.filePath!;
    const current = editor();
    const draft = current && !current.id && current.path === path && current.side === side ? current : undefined;
    const anchorLine = shift && draft ? draft.anchorLine : line;
    const startLine = Math.min(anchorLine, line), endLine = Math.max(anchorLine, line);
    const snippet = props.getSnippet ? props.getSnippet(side, startLine, endLine) : shortDiffSnippet(
      props.items.flatMap((item) => {
        if (item.kind === "skip") return [];
        const number = side === "old" ? item.oldLine : item.newLine;
        return number !== undefined && number >= startLine && number <= endLine ? [item.text] : [];
      }), 1, endLine - startLine + 1,
    );
    // The same anchor is the same note: a new range, or the first line again, keeps its text.
    changeEditor({ path, side, startLine, endLine, anchorLine, snippet, body: draft?.anchorLine === anchorLine ? draft.body : "" });
  };
  const closeEditor = () => {
    const value = editor();
    if (!value) return;
    changeEditor();
    host.querySelector<HTMLButtonElement>(`[data-review-side="${value.side}"][data-review-line="${value.endLine}"]`)?.focus({ preventScroll: true });
  };
  const saveComment = () => {
    const value = editor();
    if (!value?.body.trim()) return;
    const { id, anchorLine: _anchor, ...comment } = value;
    comment.body = comment.body.trim();
    if (id) props.onUpdateComment?.(id, comment.body);
    else props.onAddComment?.(comment);
    closeEditor();
  };
  const Gutter = (p: { side: InlineDiffComment["side"]; line?: number }) => (
    <span class="diff-no" classList={{ "review-selected": p.line !== undefined && editor()?.side === p.side
      && p.line >= editor()!.startLine && p.line <= editor()!.endLine }}>
      {p.line ?? ""}
      <Show when={canComment() && p.line !== undefined}>
        <button
          type="button"
          class="diff-add-comment"
          aria-label={t("Legg til kommentar på linje {line} ({side})", { line: p.line!, side: commentSide(p.side) })}
          title={t("Hold Shift for å velge et linjeområde")}
          data-review-side={p.side}
          data-review-line={p.line}
          onClick={(event) => selectLine(p.side, p.line!, event.shiftKey)}
        ><IconPlus size={13} /></button>
      </Show>
    </span>
  );
  const Annotations = (p: { side: InlineDiffComment["side"]; line?: number }) => {
    const matches = () => editor()?.side === p.side && editor()?.endLine === p.line;
    return (
      <Show when={p.line !== undefined}>
        <For each={commentsByLine().get(`${p.side}:${p.line}`)}>
          {(comment) => <Show when={editor()?.id !== comment.id}>
            <article class="diff-review-comment">
              <header>
                <span class="diff-review-lines">{lineLabel(comment.startLine, comment.endLine)}</span>
                <Show when={props.onUpdateComment}><button type="button" class="icon-button" aria-label={t("Rediger kommentar")} title={t("Rediger kommentar")} onClick={() => changeEditor({ ...comment, anchorLine: comment.startLine })}><IconPencil size={13} /></button></Show>
                <Show when={props.onDeleteComment}><button type="button" class="icon-button" aria-label={t("Slett kommentar")} title={t("Slett kommentar")} onClick={() => props.onDeleteComment?.(comment.id)}><IconTrash size={13} /></button></Show>
              </header>
              <p>{comment.body}</p>
            </article>
          </Show>}
        </For>
        <Show when={matches()}>
          <form class="diff-review-comment diff-review-editor" onSubmit={(event) => { event.preventDefault(); saveComment(); }}>
            <label>
              <span class="diff-review-lines">{lineLabel(editor()!.startLine, editor()!.endLine)}</span>
              <textarea
                ref={(input) => queueMicrotask(() => { if (input.isConnected) input.focus({ preventScroll: true }); })}
                class="input"
                rows={3}
                aria-label={t("Kommentar til diff")}
                value={editor()!.body}
                onInput={(event) => changeEditor({ ...editor()!, body: event.currentTarget.value })}
                onKeyDown={(event) => {
                  if (event.isComposing) return;
                  if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (event.key === "Escape") closeEditor();
                    else saveComment();
                  }
                }}
              />
            </label>
            <footer>
              <button type="button" class="btn btn-small" onClick={closeEditor}>{t("Avbryt")}</button>
              <button type="submit" class="btn btn-small btn-primary" disabled={!editor()?.body.trim()}>{t("Lagre kommentar")}</button>
            </footer>
          </form>
        </Show>
      </Show>
    );
  };

  return (
    <div
      ref={host}
      class={`diff-lines ${effective().layout === "split" ? "diff-split" : "diff-stacked"} ${canComment() ? "diff-with-review" : ""} ${props.class ?? ""}`}
      data-diff-layout={effective().layout}
      data-auto-stacked={effective().autoStacked ? "true" : undefined}
    >
      <Show
        when={effective().layout === "split"}
        fallback={
          <For each={props.items}>
            {(line, index) =>
              line.kind === "skip" ? (
                <div class="diff-skip diff-fold">{t("{count} uendrede linjer", { count: line.count })}</div>
              ) : (
                <>
                  <div class={`diff-line ${line.kind} diff-${line.kind}`}>
                    <Show when={showNumbers()}>
                      <Gutter side="old" line={line.oldLine} />
                      <Gutter side="new" line={line.newLine} />
                    </Show>
                    <span class="diff-sign" aria-hidden="true">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</span>
                    <span class="diff-text"><SpanText text={line.text} spans={stackedSpans().get(index())} kind={line.kind} /></span>
                  </div>
                  <Show when={canComment()}>
                    <Annotations side="old" line={line.oldLine} />
                    <Annotations side="new" line={line.newLine} />
                  </Show>
                  <Show when={line.noNewline}><div class="diff-eof">{t("Ingen linjeskift ved filslutt")}</div></Show>
                </>
              )
            }
          </For>
        }
      >
        <For each={splitRows()}>
          {(row) =>
            row.kind === "skip" ? (
              <div class="diff-skip diff-fold">{t("{count} uendrede linjer", { count: row.count })}</div>
            ) : (
              <div class="diff-split-row">
                <div class={`diff-split-cell diff-split-left ${row.left ? `${row.left.kind} diff-${row.left.kind}` : "empty"}`}>
                  <Show when={showNumbers()}>
                    <Gutter side="old" line={row.left?.oldLine} />
                  </Show>
                  <span class="diff-sign" aria-hidden="true">{row.left?.kind === "del" ? "−" : row.left ? " " : ""}</span>
                  <span class="diff-text">
                    <Show when={row.left}>
                      {(left) => <SpanText text={left().text} spans={row.leftSpans} kind={left().kind} />}
                    </Show>
                  </span>
                </div>
                <div class={`diff-split-cell diff-split-right ${row.right ? `${row.right.kind} diff-${row.right.kind}` : "empty"}`}>
                  <Show when={showNumbers()}>
                    <Gutter side="new" line={row.right?.newLine} />
                  </Show>
                  <span class="diff-sign" aria-hidden="true">{row.right?.kind === "add" ? "+" : row.right ? " " : ""}</span>
                  <span class="diff-text">
                    <Show when={row.right}>
                      {(right) => <SpanText text={right().text} spans={row.rightSpans} kind={right().kind} />}
                    </Show>
                  </span>
                </div>
                <Show when={canComment() && (hasAnnotation("old", row.left?.oldLine) || hasAnnotation("new", row.right?.newLine))}>
                  <div class="diff-split-annotations">
                    <div><Annotations side="old" line={row.left?.oldLine} /></div>
                    <div><Annotations side="new" line={row.right?.newLine} /></div>
                  </div>
                </Show>
              </div>
            )
          }
        </For>
      </Show>
    </div>
  );
}
