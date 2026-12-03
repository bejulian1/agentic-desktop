import { createMemo, createResource, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import type { DriverListing, GitWorkspaceState, Project } from "../../../shared/protocol";
import { get } from "../lib/api";
import { relativeTime } from "../lib/format";
import { t } from "../lib/i18n";
import { on } from "../lib/socket";
import { branchSlug, draftEnvironment, readinessOf, setDraftEnvironment } from "../state/acp-draft";
import { openAcpSetup } from "../state/acp-views";
import { app, listed, report, setFolderPickerOpen, sortedProjects } from "../state/app";
import { openThread } from "../state/navigate";
import { openProjectPicker } from "../state/project-picker";
import { splitAcpDrivers } from "../state/provider-tiers";
import { groupByProjectId } from "../state/repo-groups";
import { draftExternalFor, driverEnabled, driverFor, drivers, readyDrivers, selectDraftExternal, threadWorkspaceKind } from "../state/workspace-kind";
import { IconBranch, IconChevron, IconFolder, IconLaptop, IconSettings, IconWorktree } from "./icons";
import { AgentIcon } from "./ModelMenu";
import { IconFolderPlus } from "./nav-icons";
import { ProjectGlyph } from "./ProjectGlyph";
import "../styles/acp-draft.css";
import "../styles/provider-disclosure.css";

export function AcpDraftHero(props: { project?: Project; paneKey: string; onPick: (text: string) => void }) {
  const branchHintId = createUniqueId();
  const moreId = createUniqueId();
  const [showMore, setShowMore] = createSignal(false);
  const existing = () => app.threads[props.paneKey];
  // The same choice as the composer below: the pick for this draft, else the project's own agent.
  const activeEngineId = () => existing()?.engineId ?? draftExternalFor(props.paneKey, props.project)?.engineId;
  const activeAgentName = () => driverFor(activeEngineId())?.name ?? t("agenten");
  const environment = () => draftEnvironment(props.paneKey);
  const branch = () => {
    const selected = environment();
    return selected === "local" ? undefined : selected.worktree;
  };
  const gitProjectId = () => props.project?.folderMissing || existing() ? undefined : props.project?.id;
  const [git, { refetch }] = createResource(gitProjectId, async (projectId) => ({
    projectId,
    state: await get<GitWorkspaceState>(`/api/projects/${projectId}/git/workspace`).catch(() => null),
  }));
  const gitState = () => {
    const info = git();
    return info?.projectId === gitProjectId() && info?.state?.repository ? info.state : undefined;
  };
  onCleanup(on("git.changed", ({ projectId }) => {
    if (projectId === gitProjectId()) void refetch();
  }));

  // Agents that can take the turn come first; the ones that need setup follow in the order they
  // can be made ready.
  const agents = createMemo(() => {
    const rank = { ready: 0, warn: 1, error: 2 } as const;
    return drivers().map((driver, index) => ({ driver, index, tone: readinessOf(driver, driverEnabled(driver.id)).tone }))
      .sort((a, b) => rank[a.tone] - rank[b.tone] || a.index - b.index).map(({ driver }) => driver);
  });
  const agentTiers = createMemo(() => {
    const promoted = new Set(app.settings.enabledExternalDrivers);
    const active = activeEngineId();
    if (active) promoted.add(active);
    return splitAcpDrivers(agents(), promoted);
  });
  const agentChip = (driver: DriverListing) => {
    const status = () => readinessOf(driver, driverEnabled(driver.id));
    const chip = () => <>
      <AgentIcon driver={driver} engineId={driver.id} size={16} />
      <span title={driver.name}>{driver.name}</span>
      <span class="acp-draft-status" data-tone={status().tone}>{status().label}</span>
    </>;
    return (
      <Show when={status().action} fallback={
        <button type="button" class="acp-draft-chip" aria-pressed={driver.id === activeEngineId()}
          onClick={() => selectDraftExternal(props.paneKey, props.project?.id, { engineId: driver.id, modelId: null })}>
          {chip()}
        </button>
      }>
        {(action) => <div class="acp-draft-chip">
          {chip()}
          <button type="button" class="acp-draft-setup"
            aria-label={action() === "login" ? t("Logg inn på {agent}", { agent: driver.name }) : t("Sett opp {agent}", { agent: driver.name })}
            onClick={() => openAcpSetup(driver.id)}>
            {action() === "login" ? t("Logg inn") : t("Sett opp")}
          </button>
        </div>}
      </Show>
    );
  };

  const recent = createMemo(() => {
    const projectId = props.project?.id;
    if (!projectId) return [];
    return Object.values(app.threads)
      .filter((thread) => listed(thread) && !thread.archived && thread.projectId === projectId && threadWorkspaceKind(thread) === "acp")
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 3);
  });

  function chooseWorktree(button: HTMLButtonElement): void {
    if (branch() !== undefined) return;
    const prompt = button.closest(".pane-inner")?.querySelector<HTMLTextAreaElement>(".composer-input textarea");
    setDraftEnvironment(props.paneKey, { worktree: branchSlug(prompt?.value ?? "") });
  }

  return (
    <div class="pane-empty home-code home-start acp-draft-hero" data-size="compact" data-testid="pane-empty">
      <div class="acp-draft-content">
        <h2 class="home-title">{props.project
          ? t("Hva skal {agent} gjøre i {project}?", { agent: activeAgentName(), project: props.project.name })
          : t("Velg et prosjekt for å starte")}</h2>

        <div class="acp-draft-choices">
          <div class="acp-draft-group" role="group" aria-label={t("Prosjekt")}>
            <span class="acp-draft-label">{t("Prosjekt")}</span>
            <Show when={props.project || sortedProjects().length} fallback={
              <button type="button" class="acp-draft-chip" onClick={() => setFolderPickerOpen(true)}>
                <IconFolderPlus size={16} />{t("Åpne mappe…")}
              </button>
            }>
              <button type="button" class="acp-draft-chip" aria-haspopup="dialog" onClick={() => openProjectPicker(props.paneKey)}>
                <Show when={props.project} fallback={<><IconFolder size={16} />{t("Velg prosjekt")}</>}>
                  {(project) => <><ProjectGlyph project={project()} fallbackProjectId={groupByProjectId().get(project().id)?.mainProjectId ?? undefined} size={16} /><span title={project().name}>{project().name}</span></>}
                </Show>
              </button>
            </Show>
          </div>

          <div class="acp-draft-group" role="group" aria-label={t("Agent")}>
            <span class="acp-draft-label">{t("Agent")}</span>
            <div class="acp-draft-agent-controls">
              <div class="acp-draft-agent-list">
                <For each={agentTiers().primary}>{agentChip}</For>
                <Show when={agentTiers().extra.length}>
                  <button type="button" class="acp-draft-chip provider-disclosure provider-disclosure-compact" data-testid="acp-draft-more-agents"
                    aria-expanded={showMore()} aria-controls={moreId}
                    title={showMore() ? undefined : t("Flere agenter ({count})", { count: agentTiers().extra.length })}
                    onClick={() => setShowMore((open) => !open)}>
                    <IconChevron size={14} />{showMore() ? t("Skjul ekstra agenter") : t("+{count} flere", { count: agentTiers().extra.length })}
                  </button>
                  <div id={moreId} class="provider-disclosure-content" hidden={!showMore()}>
                    <Show when={showMore()}><For each={agentTiers().extra}>{agentChip}</For></Show>
                  </div>
                </Show>
              </div>
              <button type="button" class="btn btn-small acp-draft-setup-link" classList={{ "btn-primary": readyDrivers().length === 0 }}
                onClick={() => openAcpSetup()}>
                <IconSettings size={14} />{t("Åpne 3-trinns oppsett")}
              </button>
            </div>
          </div>

          {/* The row is there from the first frame, so the page does not jump when Git has answered.
              The worktree choice joins it once the folder is known to be a repository. */}
          <Show when={props.project && !props.project.folderMissing && !existing()}>
            <div class="acp-draft-group" role="group" aria-label={t("Miljø")}>
              <span class="acp-draft-label">{t("Miljø")}</span>
              <div class="acp-draft-environment">
                <div class="acp-draft-toggle">
                  <button type="button" class="acp-draft-chip" aria-pressed={branch() === undefined}
                    onClick={() => setDraftEnvironment(props.paneKey, "local")}>
                    <IconLaptop size={15} />{t("Lokalt")}
                  </button>
                  <Show when={gitState()}>
                    {(state) => <button type="button" class="acp-draft-chip" aria-pressed={branch() !== undefined} disabled={!state().hasCommits}
                      title={state().hasCommits ? undefined : t("Repoet trenger en første commit før du kan lage et arbeidstre.")}
                      onClick={(event) => chooseWorktree(event.currentTarget)}>
                      <IconWorktree size={15} />{t("Nytt arbeidstre")}
                    </button>}
                  </Show>
                </div>
                <Show when={branch() !== undefined && gitState()}>
                  {(state) => <>
                    <label class="acp-draft-branch">
                      <span class="acp-draft-label">{t("Nytt grennavn")}</span>
                      <span class="acp-draft-branch-field">
                        <IconBranch size={15} />
                        <input class="input" value={branch() ?? ""} maxlength={120} spellcheck={false} autocomplete="off"
                          aria-describedby={branchHintId} onInput={(event) => setDraftEnvironment(props.paneKey, { worktree: event.currentTarget.value })} />
                      </span>
                    </label>
                    <span class="acp-draft-hint" id={branchHintId}>{t("Lages fra {branch} når du sender", { branch: state().branch ?? "HEAD" })}</span>
                  </>}
                </Show>
              </div>
            </div>
          </Show>
        </div>

        <Show when={recent().length}>
          <section class="acp-draft-recent" aria-label={t("Nylige tråder")}>
            <h3 class="acp-draft-label">{t("Nylige tråder")}</h3>
            <ul>
              <For each={recent()}>{(thread) => <li>
                <span class="acp-draft-thread" title={thread.title}>{thread.title}</span>
                <time datetime={new Date(thread.updatedAt).toISOString()}>{relativeTime(thread.updatedAt)}</time>
                <button type="button" class="btn btn-small" aria-label={t("Fortsett {title}", { title: thread.title })}
                  onClick={() => void openThread(thread).catch(report)}>{t("Fortsett")}</button>
              </li>}</For>
            </ul>
          </section>
        </Show>
      </div>
    </div>
  );
}
