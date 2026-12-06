import { createEffect, createMemo, createSignal, createUniqueId, For, Match, Show, Switch, type JSX } from "solid-js";
import { pullUrl } from "../../../shared/linked-pr";
import type { Thread } from "../../../shared/protocol";
import { plural, t } from "../lib/i18n";
import { relativeTime } from "../lib/format";
import { openLink } from "../lib/links";
import { app, currentProject, LOCAL_SCOPE, mode, modelName, scope, setSettingsOpen } from "../state/app";
import { actions, focusedThread } from "../state/actions";
import { gitInfo, loadGitInfo } from "../state/home";
import { chatProjectFor, openThread } from "../state/navigate";
import { diffStats, loadDiffStats } from "../state/nav";
import { showPanel } from "../state/panel";
import { actionsFor, openActionsEditor, openVscode, runProjectAction } from "../state/project-actions";
import { detectedGitHostFor } from "../state/git-host";
import { draftPaneModels, pendingModelSelection } from "../state/thread-model-selection";
import { gridFor } from "../state/grid";
import { displayKeys, keysFor } from "../state/shortcuts";
import { STATE_LABEL, threadState } from "../state/thread-status";
import { setThreadDetailsOpen, threadDetailsAvailable, threadDetailsOpen } from "../state/thread-details";
import { ChatProjectGlyph } from "./ChatProjectGlyph";
import { GitHostIcon } from "./GitHostIcon";
import { IconPullRequest } from "./GitHubShared";
import { LinkedPrChip } from "./LinkedPrChip";
import { openGitWorkspace } from "./dialog-state";
import { IconAgent, IconBranch, IconChat, IconChevron, IconDiff, IconFolder, IconList, IconMonitor, IconPlay, IconPlus, IconSettings, IconVsCode } from "./icons";
import { FOCUSABLE, Popover } from "./Popover";
import { ProjectGlyph } from "./ProjectGlyph";
import { modelProvider, ProviderGlyph } from "./ProviderGlyph";

function Row(props: { icon: JSX.Element; label: JSX.Element; hint?: JSX.Element; onClick: () => void; testid?: string; expanded?: boolean; title?: string }) {
  return (
    <button type="button" class="details-row" data-testid={props.testid} aria-expanded={props.expanded} title={props.title} onClick={props.onClick}>
      <span class="details-row-icon">{props.icon}</span>
      <span class="details-row-label">{props.label}</span>
      <Show when={props.hint !== undefined}><span class="details-row-hint">{props.hint}</span></Show>
    </button>
  );
}

const project = () => mode() === "code" ? currentProject() : undefined;
// The list shows the eight most relevant agents; «Vis alle» opens the rest in place.
const AGENT_LIMIT = 8;

function Card(props: { close: () => void; agents: Thread[] }) {
  const chatProject = () => {
    if (mode() !== "chat") return;
    const current = focusedThread();
    const id = current ? current.chatProjectId : chatProjectFor(gridFor("chat").focused());
    return id ? app.chatProjects[id] : undefined;
  };
  const thread = focusedThread;
  const run = (fn: () => unknown) => {
    props.close();
    void fn();
  };
  createEffect(() => {
    const p = project();
    if (p) loadGitInfo(p.id);
  });
  if (project()) loadDiffStats();
  const branch = () => (project() ? gitInfo(project()!.id) : undefined);
  // v1.3.0: the project's actions (or Denne datamaskinen's), run in a new terminal tab.
  const scopeId = () => project()?.id ?? LOCAL_SCOPE;
  const scripts = () => actionsFor(scopeId());
  const visibleScripts = () => scripts().slice(0, 5);
  const scriptRows = () => (
    <>
      <For each={visibleScripts()}>
        {(action) => (
          <Row
            icon={<IconPlay size={15} />}
            label={action.name}
            hint={action.shortcut ? <kbd class="details-kbd">{displayKeys(action.shortcut)}</kbd> : undefined}
            title={t("Kjør i terminalen: {command}", { command: action.command })}
            testid="details-action"
            onClick={() => run(() => runProjectAction(scopeId(), action))}
          />
        )}
      </For>
      <Show when={scripts().length > 5}>
        <Row
          icon={<IconChevron size={15} />}
          label={t("Alle handlinger ({count})…", { count: scripts().length })}
          testid="details-all-actions"
          onClick={() => run(() => setSettingsOpen("projects"))}
        />
      </Show>
      <Row icon={<IconPlus size={15} />} label={t("Legg til prosjektskript")} title={t("Lag en kommando som kan kjøres i prosjektets terminal")} testid="details-add-action" onClick={() => run(() => openActionsEditor(scopeId()))} />
    </>
  );
  const stat = () => (thread() ? diffStats()[thread()!.id] : undefined);
  const modelId = () => {
    const current = thread();
    if (current) {
      const pending = pendingModelSelection(current.id);
      return pending ? pending.modelId : current.modelId;
    }
    return draftPaneModels[gridFor(scope()).focused()] ?? project()?.defaultModelId;
  };
  const provider = createMemo(() => modelProvider(modelId()));
  const [expanded, setExpanded] = createSignal<boolean>();
  const [showAll, setShowAll] = createSignal(false);
  const list = () => expanded() ?? (props.agents.length > 0);
  const sorted = createMemo(() => props.agents.slice().sort((a, b) =>
    Number(b.running) - Number(a.running) ||
    Number(b.parentThreadId === thread()?.id) - Number(a.parentThreadId === thread()?.id) ||
    b.updatedAt - a.updatedAt));
  const shownAgents = () => showAll() ? sorted() : sorted().slice(0, AGENT_LIMIT);
  const headingId = createUniqueId();
  let card!: HTMLDivElement;
  // A dialog in a portal at the end of the page: Tab goes round inside it instead of falling out
  // onto whatever comes after, and Esc gives the focus back to the button that opened it.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.close();
      return;
    }
    if (event.key !== "Tab") return;
    const items = [...card.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.checkVisibility());
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !card.contains(active) || active === card.querySelector(".details-heading"))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };
  return (
    <div class="details-card" ref={card} role="dialog" aria-labelledby={headingId} data-testid="thread-details-card" onKeyDown={onKeyDown}>
      <h2 class="details-heading" id={headingId} tabIndex={-1}>{t("Trådoversikt")}</h2>
      <div class="details-group" data-group="project">
        <div class="details-project">
          <span class="details-project-glyph" aria-hidden="true">
            <Switch fallback={mode() === "chat" ? <IconChat size={16} /> : <IconMonitor size={16} />}>
              <Match when={project()}>{p => <ProjectGlyph project={p()} size={16} />}</Match>
              <Match when={chatProject()}>{p => <ChatProjectGlyph project={p()} size={16} />}</Match>
            </Switch>
          </span>
          <span class="details-project-text">
            <strong>{project()?.name ?? chatProject()?.name ?? (mode() === "chat" ? t("Chat uten prosjekt") : t("Denne datamaskinen"))}</strong>
            <Show when={project()}>{(p) => <bdo dir="ltr" class="details-path" title={p().path}>{p().path}</bdo>}</Show>
          </span>
          <Show when={project()}>
            <button type="button" class="icon-button" data-testid="details-open-files" title={t("Åpne Filer")} aria-label={t("Åpne Filer")} onClick={() => run(() => showPanel("files"))}><IconFolder size={14} /></button>
          </Show>
        </div>
        <Show when={detectedGitHostFor(project()?.id)}>{host =>
          <Row icon={<GitHostIcon host={host().icon} size={15} label={host().hostName} />}
            label={host().repo} hint={host().hostName} title={host().remoteWebUrl}
            testid="details-repo" onClick={() => run(() => openLink(host().remoteWebUrl))} />
        }</Show>
        <div class="details-model" data-testid="details-model" title={provider().label}>
          <span class="details-row-icon"><ProviderGlyph family={provider().family} provider={provider().provider} size={15} /></span>
          <span class="details-model-name">{modelName(modelId())}</span>
        </div>
        <Show
          when={project()}
          fallback={<><Row icon={<IconFolder size={15} />} label={t("Åpne mappe…")} onClick={() => run(actions.openFolder)} /><Show when={mode() === "code"}>{scriptRows()}</Show></>}
        >
          {(p) => (
            <>
              <Row icon={<IconVsCode size={15} />} label={t("Åpne i VS Code")} title={t("Åpne prosjektmappen i VS Code")} testid="details-vscode" onClick={() => run(() => openVscode(p().id))} />
              {scriptRows()}
              <Row icon={<IconSettings size={15} />} label={t("Prosjektinnstillinger")} title={t("Navn, ikon, standardvalg og instruksjoner for prosjektet")} testid="details-project-settings" onClick={() => run(() => setSettingsOpen("projects"))} />
            </>
          )}
        </Show>
      </div>
      <Show when={project() || thread()?.linkedPr}>
        <div class="details-group" data-group="git">
          <Show when={project()}>{p => <>
            <Show when={thread()?.worktreeBranch ?? branch()?.branch}>
              {(name) => <Row icon={<IconBranch size={15} />} label={<span class="details-branch">{name()}</span>} hint={thread()?.worktreePath ? t("Arbeidstre") : branch()?.detached ? t("frakoblet HEAD") : undefined} title={thread()?.worktreePath ?? t("Gren: {name}", { name: name() })} testid="details-branch" onClick={() => run(() => openGitWorkspace(p().id))} />}
            </Show>
            <Row icon={<IconBranch size={15} />} label={t("Git-arbeidsområde")} title={t("Grener og arbeidstrær for prosjektet")} testid="details-git" onClick={() => run(() => openGitWorkspace(p().id, true))} />
            <Row
              icon={<IconDiff size={15} />}
              label={t("Endringer")}
              testid="details-changes"
              hint={stat() && (stat()!.additions || stat()!.deletions) ? <span class="details-counts"><span class="diff-add">+{stat()!.additions}</span> <span class="diff-del">−{stat()!.deletions}</span></span> : undefined}
              onClick={() => run(() => showPanel("changes"))}
            />
            <Row icon={<IconPullRequest size={15} />} label={t("Pull requests")} testid="details-pulls"
              onClick={() => run(() => showPanel("github"))} />
          </>}</Show>
          <Show when={thread()?.linkedPr}>{pr =>
            <Row icon={<IconPullRequest size={15} />} label={t("Tilknyttede pull requests")} hint={<LinkedPrChip pr={pr()} />}
              testid="details-linked-pr" onClick={() => run(() => mode() === "code" ? showPanel("linked-prs") : openLink(pullUrl(pr(), app.settings.customGitHosts)))} />
          }</Show>
        </div>
      </Show>
      <div class="details-group" data-group="agents">
        <Row
          icon={<span class="details-chevron" classList={{ open: list() }}><IconChevron size={14} /></span>}
          label={t("Underagenter")}
          hint={<span class="details-count" data-testid="details-agent-count" title={plural(props.agents.length, "{count} tråd", "{count} tråder")}>{props.agents.length}</span>}
          expanded={list()}
          testid="details-agents"
          onClick={() => setExpanded(!list())}
        />
        <Show when={list()}>
          <ul class="details-agent-list" aria-label={t("Underagenter")}>
            <For each={shownAgents()} fallback={<li class="details-empty">{t("Ingen ennå. Agenter som tråden starter, står her.")}</li>}>
              {(agent) => {
                const state = () => threadState(agent, false);
                return (
                  <li>
                    <button type="button" class="details-agent" data-testid="details-agent" onClick={() => run(() => openThread(agent))}>
                      <span class="thread-dot" classList={{ running: state() === "running" }} data-state={state()} title={STATE_LABEL[state()] || undefined} aria-hidden="true" />
                      <span class="sr-only">{(STATE_LABEL[state()] || t("Inaktiv")) + ": "}</span>
                      <span class="details-agent-title">{agent.title}</span>
                      <span class="details-agent-age">{relativeTime(agent.updatedAt)}</span>
                    </button>
                  </li>
                );
              }}
            </For>
          </ul>
          <Show when={sorted().length > AGENT_LIMIT}>
            <button type="button" class="details-more link-button" data-testid="details-agents-all" aria-expanded={showAll()} onClick={() => setShowAll(!showAll())}>
              {showAll() ? t("Vis færre") : t("Vis alle underagenter ({count})", { count: sorted().length })}
            </button>
          </Show>
        </Show>
        <Show when={mode() === "code"}>
          <Row icon={<IconAgent size={15} />} label={t("Agenter")} title={t("Agenter i tråden og prosjektet")}
            onClick={() => run(() => showPanel("agents"))} />
        </Show>
      </div>
    </div>
  );
}

export function ThreadDetailsButton() {
  const agents = createMemo(() => {
    const id = focusedThread()?.id;
    const projectId = project()?.id;
    if (!id && !projectId) return [];
    return Object.values(app.threads).filter((agent): agent is Thread => !!agent && !agent.archived && agent.id !== id
      && ((!!id && agent.parentThreadId === id) || (!!projectId && agent.origin === "agent" && agent.projectId === projectId)));
  });
  const running = createMemo(() => agents().filter(agent => agent.running).length);
  const overviewTip = () => t("Trådoversikt: underagenter, repo og PR ({keys})", { keys: displayKeys(keysFor("view.details")) });
  // The card goes with the thread, the mode and the page: it is for the thread on show.
  createEffect(() => { if (!threadDetailsAvailable()) setThreadDetailsOpen(false); });
  createEffect(() => { mode(); focusedThread()?.id; project()?.id; setThreadDetailsOpen(false); });
  let trigger: HTMLButtonElement | undefined;
  const close = () => setThreadDetailsOpen(false);
  return (
    <Show when={threadDetailsAvailable()}>
      <Popover
        open={threadDetailsOpen()}
        onClose={close}
        align="right" below fixed portal stable gap={4} returnFocus autoFocus=".details-card button:not([disabled])"
        panelClass="thread-details-popover"
        class="thread-details-anchor"
        trigger={
          <button
            ref={trigger}
            type="button"
            class="icon-button details-trigger"
            data-testid="thread-details-button"
            title={overviewTip()}
            aria-label={t("Trådoversikt")}
            aria-description={running() ? plural(running(), "{count} underagent jobber…", "{count} underagenter jobber…") : overviewTip()}
            aria-haspopup="dialog"
            aria-expanded={threadDetailsOpen()}
            onClick={() => setThreadDetailsOpen(!threadDetailsOpen())}
          >
            <IconList />
            <Show when={running() || focusedThread()?.linkedPr}>
              <span class="details-indicator" classList={{ running: running() > 0 }} aria-hidden="true" />
            </Show>
          </button>
        }
      >
        <Card agents={agents()} close={() => { close(); trigger?.focus({ preventScroll: true }); }} />
      </Popover>
    </Show>
  );
}
