import { createMemo, createSignal, For, Show } from "solid-js";
import { hunks } from "../../../shared/line-diff";
import { t } from "../lib/i18n";
import { app } from "../state/app";
import type { ToolRow } from "../state/thread-model";
import { acpDiffTotals, acpFileDiff } from "./acp-tool-words";
import { DiffBlock } from "./DiffBlock";
import { IconChevron } from "./icons";
import "../styles/acp-tool-cards.css";

const PREVIEW_FILES = 3;
const PREVIEW_LINES = 40;

function DiffCounts(props: { additions: number; deletions: number }) {
  return (
    <span class="acp-diff-counts">
      <span class="change-add">+{props.additions}</span>{" "}<span class="change-del">−{props.deletions}</span>
    </span>
  );
}

export function AcpToolDiff(props: { row: ToolRow }) {
  const [open, setOpen] = createSignal(app.settings.codeTranscriptView === "detailed");
  const [full, setFull] = createSignal(false);
  const diffs = createMemo(() => (props.row.rev(), props.row.acp?.diffs));
  const files = createMemo(() => (diffs() ?? []).map(diff => ({ ...acpFileDiff(diff), path: diff.path, truncated: diff.truncated })));
  const totals = createMemo(() => acpDiffTotals(files()));
  const visible = () => full() ? files() : files().slice(0, PREVIEW_FILES);
  const hasMore = () => files().length > PREVIEW_FILES || files().some(file => file.lines.length > PREVIEW_LINES);

  return (
    <Show when={files().length}>
      <div class="acp-tool-diff">
        <button type="button" class="acp-diff-toggle" aria-expanded={open()} onClick={() => setOpen(!open())}>
          <span class="acp-diff-chevron" aria-hidden="true"><IconChevron size={12} /></span>
          <span>{open() ? t("Skjul diff") : t("Vis diff")}</span>
          <span class="acp-diff-meta">{files().length === 1 ? t("1 fil") : t("{count} filer", { count: files().length })}</span>
          <DiffCounts additions={totals().additions} deletions={totals().deletions} />
        </button>
        <Show when={open()}>
          <div class="acp-diff-files" role="region" aria-label={t("Filendringer")} tabIndex={0}>
            <For each={visible()}>
              {file => {
                const preview = file.lines.length > PREVIEW_LINES ? hunks(file.lines).slice(0, PREVIEW_LINES) : file.lines;
                return (
                  <div class="acp-diff-file">
                    <div class="acp-diff-file-head">
                      <span class="acp-diff-path" title={file.path}>{file.path}</span>
                      <DiffCounts additions={file.additions} deletions={file.deletions} />
                      <Show when={file.truncated}><span class="acp-diff-meta">{t("Diffen er avkortet")}</span></Show>
                    </div>
                    <div class="acp-diff-lines"><DiffBlock items={full() ? file.lines : preview} layout="stacked" /></div>
                  </div>
                );
              }}
            </For>
          </div>
          <Show when={hasMore()}>
            <button type="button" class="acp-diff-more" aria-expanded={full()} onClick={() => setFull(!full())}>
              {full() ? t("Vis mindre") : t("Vis hele diffen")}
            </button>
          </Show>
        </Show>
      </div>
    </Show>
  );
}
