import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import type { AcpDiff, AcpToolKind, ApprovalPreview } from "../../../shared/acp-session.ts";
import { hunks, lineDiff } from "../../../shared/line-diff.ts";
import type { ApprovalDecision } from "../../../shared/protocol.ts";
import { t } from "../lib/i18n";
import { approvalButtons, approvalHeadline, commandNeedsBlock, shouldHandleApprovalShortcut } from "../state/acp-approval";
import { DiffBlock } from "./DiffBlock";
import { IconArrowUp, IconEye, IconFilePlus, IconGlobe, IconInfo, IconPencil, IconShield, IconTerminal, IconTrash } from "./icons";
import { Rich } from "./settings/parts";
import "../styles/acp-approval.css";

const PREVIEW_LINES = 40;
const kindIcons: Partial<Record<AcpToolKind, typeof IconShield>> = {
  read: IconEye,
  edit: IconPencil,
  delete: IconTrash,
  move: IconArrowUp,
  execute: IconTerminal,
  fetch: IconGlobe,
};

function ApprovalDiff(props: { diff: AcpDiff }) {
  const [expanded, setExpanded] = createSignal(false);
  const lines = createMemo(() => lineDiff(props.diff.oldText, props.diff.newText).lines);
  const canExpand = () => lines().length > PREVIEW_LINES;
  const shown = createMemo(() => canExpand() && !expanded() ? hunks(lines()).slice(0, PREVIEW_LINES) : lines());
  return (
    <div class="acp-approval-diff">
      <div class="acp-approval-diff-header">
        <code title={props.diff.path}>{props.diff.path}</code>
        <Show when={canExpand()}>
          <button type="button" class="approval-more" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
            {expanded() ? t("Vis mindre") : t("Vis hele")}
          </button>
        </Show>
      </div>
      <Show when={shown().length}>
        <DiffBlock class="acp-approval-diff-lines" items={shown()} layout="stacked" ignoreWhitespace={false} />
      </Show>
      <Show when={props.diff.truncated}><p class="acp-approval-note">{t("Agenten har avkortet forhåndsvisningen.")}</p></Show>
    </div>
  );
}

export function AcpApprovalPreview(props: {
  preview: ApprovalPreview;
  canAllowAlways: boolean;
  busy: boolean;
  onAnswer: (decision: ApprovalDecision) => void;
}) {
  const headline = createMemo(() => approvalHeadline(props.preview));
  const buttons = createMemo(() => approvalButtons(props.preview, props.canAllowAlways));
  const persistentWarning = (decision: ApprovalDecision) => decision === "allow-always"
    && ["execute", "delete", "move"].includes(props.preview.toolKind)
    ? t("Agenten kan huske dette valget utover denne økten.") : undefined;
  const headlineTexts = createMemo<Record<string, string>>(() => ({
    "Vil opprette {target}": t("Vil opprette {target}"),
    "Vil redigere {target}": t("Vil redigere {target}"),
    "Vil slette {target}": t("Vil slette {target}"),
    "Vil kjøre {target}": t("Vil kjøre {target}"),
    "Vil hente {target}": t("Vil hente {target}"),
    "Vil flytte {target}": t("Vil flytte {target}"),
    "Vil lese {target}": t("Vil lese {target}"),
  }));
  const buttonLabels = createMemo<Record<string, string>>(() => ({
    "Avslå": t("Avslå"),
    "Tillat alltid i denne økten": t("Tillat alltid i denne økten"),
    "Tillat én gang": t("Tillat én gang"),
  }));
  let title!: HTMLDivElement;
  onMount(() => {
    const card = title.closest<HTMLElement>(".approval-card");
    if (!card) return;
    const pane = card.closest<HTMLElement>(".pane-inner");
    const scope = pane ?? card;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || props.busy) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const cardFocused = card.contains(target);
      const field = pane?.querySelector<HTMLTextAreaElement>(".composer .composer-input > textarea");
      if (!cardFocused && (!field || target !== field || field.hasAttribute("aria-activedescendant"))) return;
      // Enter still activates a focused button, including the diff toggle.
      if (event.key === "Enter" && (event.shiftKey || target.closest("button"))) return;
      const decision = shouldHandleApprovalShortcut(event, {
        cardFocused,
        // Attachments and a chosen skill are a draft too, also before any text is written.
        textareaHasText: !!field?.value || !!pane?.querySelector(".composer .composer-attachments"),
        isNewestPending: card === card.parentElement?.lastElementChild,
      });
      if (!decision || !buttons().some((button) => button.decision === decision)) return;
      event.preventDefault();
      event.stopPropagation();
      props.onAnswer(decision);
    };
    scope.addEventListener("keydown", onKey);
    onCleanup(() => scope.removeEventListener("keydown", onKey));
  });

  const KindIcon = () => {
    const Icon = headline().verb === "Vil opprette {target}" ? IconFilePlus : kindIcons[headline().kind] ?? IconShield;
    return <Icon size={15} />;
  };

  return (
    <>
      <div class="approval-title" ref={title}>
        <KindIcon />
        <span class="approval-what">
          <Show when={headline().target} fallback={t("Vil bruke et verktøy")}>
            {(target) => <Rich text={headlineTexts()[headline().verb]} parts={{ target: <code title={target()}>{target()}</code> }} />}
          </Show>
        </span>
      </div>
      <Show when={props.preview.diff}>{(diff) => <ApprovalDiff diff={diff()} />}</Show>
      <Show when={props.preview.command}>
        {(command) => <>
          <Show when={props.preview.cwd}>{(cwd) => <p class="acp-approval-note">{t("i {cwd}", { cwd: cwd() })}</p>}</Show>
          <Show when={commandNeedsBlock(command())}><pre class="acp-approval-cmd" tabIndex={0}>{command()}</pre></Show>
        </>}
      </Show>
      <Show when={props.preview.locations.length > 1}>
        <ul class="acp-approval-locations">
          <For each={props.preview.locations}>{(location) => <li><code>{location.path}</code></li>}</For>
        </ul>
      </Show>
      <div class="approval-actions">
        <For each={buttons()}>
          {(button) => (
            <button
              type="button"
              class="btn"
              classList={{ "btn-primary": button.primary }}
              disabled={props.busy}
              title={button.title ?? persistentWarning(button.decision)}
              aria-description={persistentWarning(button.decision)}
              aria-keyshortcuts={button.key === "Esc" ? "Escape" : button.key}
              onClick={() => props.onAnswer(button.decision)}
            >
              {buttonLabels()[button.label]}
              <kbd class="approval-key" classList={{ "approval-key-card": button.key === "A" }} aria-hidden="true">{button.key}</kbd>
              <Show when={persistentWarning(button.decision)}>
                {(warning) => <span class="acp-approval-permission-info" title={warning()} aria-hidden="true"><IconInfo size={13} /></span>}
              </Show>
            </button>
          )}
        </For>
      </div>
    </>
  );
}
