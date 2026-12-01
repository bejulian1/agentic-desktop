import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { createStore } from "solid-js/store";
import type { ProjectScript, ProjectScriptRunState, ProjectScriptsSnapshot } from "../../../shared/protocol";
import { get, post } from "../lib/api";
import { t } from "../lib/i18n";
import { on, onOpen } from "../lib/socket";
import { app, codeScope, report, scope } from "../state/app";
import { openTerminalDrawer, rememberTerminalDrawerTab } from "../state/terminal-drawer";
import { openEditProject } from "./dialog-state";
import { confirmDialog } from "./dialogs";
import { IconChevronDown, IconSettings, IconStop, IconTerminal } from "./icons";
import { Popover } from "./Popover";
import { ScriptIcon } from "./project-script-icons";

export function ProjectScriptRunner(props: { projectId: string }) {
  const id = props.projectId;
  const endpoint = `/api/projects/${encodeURIComponent(id)}/scripts`;
  const [open, setOpen] = createSignal(false);
  const [snapshot, setSnapshot] = createSignal<ProjectScriptsSnapshot>();
  const [runs, setRuns] = createStore<Record<string, ProjectScriptRunState>>(Object.create(null));
  const [busy, setBusy] = createStore<Record<string, boolean>>(Object.create(null));
  const events = new Map<string, number>();
  let event = 0;
  let request = 0;
  let disposed = false;
  const scripts = createMemo(() => [
    ...app.projects[id]?.scripts ?? [],
    ...(snapshot()?.scripts.filter((script) => script.source === "repo") ?? []),
  ]);
  const active = createMemo(() => Object.values(runs).filter((run) => run?.status === "running"));
  const removed = createMemo(() => active().filter((run) => !scripts().some(({ id }) => id === run.scriptId)));

  const load = async (showError = false) => {
    const latest = ++request;
    const before = event;
    try {
      const data = await get<ProjectScriptsSnapshot>(endpoint);
      if (disposed || latest !== request) return;
      setSnapshot(data);
      const saved = new Set(data.runs.map((run) => run.scriptId));
      for (const id of Object.keys(runs)) if (!saved.has(id) && (events.get(id) ?? 0) <= before) setRuns(id, undefined!);
      for (const run of data.runs) if ((events.get(run.scriptId) ?? 0) <= before) setRuns(run.scriptId, run);
    } catch (error) {
      if (!disposed && showError) report(error);
    }
  };

  onCleanup(on("script.state", ({ state }) => {
    if (state.projectId !== id) return;
    events.set(state.scriptId, ++event);
    setRuns(state.scriptId, state);
  }));
  onCleanup(on("git.changed", ({ projectId }) => { if (projectId === id) void load(); }));
  onCleanup(on("project.files-changed", ({ projectId, paths }) => {
    if (projectId === id && paths.some((path) => path === "." || path === ".agentic" || path === ".agentic/scripts.json")) void load();
  }));
  let path = app.projects[id]?.path;
  let trustHash = app.projects[id]?.scriptsTrustHash;
  onCleanup(on("project.changed", ({ project }) => {
    if (project.id !== id || (project.path === path && project.scriptsTrustHash === trustHash)) return;
    path = project.path;
    trustHash = project.scriptsTrustHash;
    void load();
  }));
  onCleanup(onOpen(() => void load()));
  onCleanup(() => { disposed = true; });

  const toggle = () => {
    setOpen(!open());
    if (open()) void load(true);
  };
  const unapproved = (script: ProjectScript) => {
    const repo = snapshot()?.repo;
    return script.source === "repo" && !(repo && "trusted" in repo && repo.trusted);
  };
  const action = async (scriptId: string, script?: ProjectScript) => {
    if (busy[scriptId]) return;
    const stop = runs[scriptId]?.status === "running";
    const source = script?.source;
    const repo = snapshot()?.repo;
    const before = events.get(scriptId);
    setBusy(scriptId, true);
    try {
      // A cloned repository can add scripts here. Before one is approved, show the whole command first.
      if (!stop && script && unapproved(script)) {
        setOpen(false);
        const ok = await confirmDialog({
          title: t("Kjøre et skript som ikke er godkjent?"),
          text: t("«{name}» kommer fra .agentic/scripts.json i repoet og er ikke godkjent i prosjektinnstillingene. Kjør det bare hvis du stoler på kommandoen.", { name: script.name }),
          code: script.command,
          confirm: t("Kjør"),
          danger: true,
        });
        if (!ok || disposed) return;
      }
      const state = await post<ProjectScriptRunState>(`${endpoint}/${encodeURIComponent(scriptId)}/${stop ? "stop" : "run"}`,
        source === "repo" && repo && "hash" in repo ? { repoHash: repo.hash } : undefined);
      if (disposed) return;
      if (events.get(scriptId) === before) setRuns(scriptId, state);
      if (!stop && state.terminalId && scope() === codeScope(id)) {
        rememberTerminalDrawerTab(id, state.terminalId);
        openTerminalDrawer();
      }
    } catch (error) {
      report(error);
      void load();
    } finally {
      setBusy(scriptId, false);
    }
  };

  return (
    <Show when={scripts().length || active().length}>
      <Popover open={open()} onClose={() => setOpen(false)} align="right" fixed portal below returnFocus panelClass="script-runner-popover" trigger={
        <button type="button" class="top-chip script-runner-trigger" title={t("Skript")} aria-label={t("Skript")} aria-expanded={open()} onClick={toggle}>
          <IconTerminal size={14} />
          <span class="hide-small">{t("Skript")}</span>
          <Show when={active().length}><span class="playtest-dot" data-testid="script-running-dot" aria-label={t("Kjører")} /></Show>
          <IconChevronDown size={11} />
        </button>
      }>
        <div class="script-runner-list" role="group" aria-label={t("Skript")}>
          <For each={scripts()}>{(script) => {
            const status = () => runs[script.id]?.status;
            return (
              <div class="script-runner-row">
                <ScriptIcon icon={script.icon} />
                <div class="script-runner-name">
                  <strong title={script.name}>{script.name}</strong>
                  <code title={script.command}>{script.command}</code>
                </div>
                <Show when={status() === "error"}><span class="script-runner-error" role="status">{t("Feil")}</span></Show>
                <Show when={status() !== "error" && unapproved(script)}><span class="pill script-runner-unapproved">{t("Ikke godkjent")}</span></Show>
                <button type="button" class="btn btn-small" disabled={busy[script.id]}
                  aria-label={status() === "running" ? t("Stopp {name}", { name: script.name }) : t("Kjør {name}", { name: script.name })}
                  onClick={() => void action(script.id, script)}>
                  {status() === "running" ? t("Stopp") : t("Kjør")}
                </button>
              </div>
            );
          }}</For>
          <For each={removed()}>{(run) => (
            <div class="script-runner-row">
              <IconTerminal size={14} />
              <div class="script-runner-name"><strong>{run.name ?? run.scriptId}</strong></div>
              <button type="button" class="btn btn-small" disabled={busy[run.scriptId]}
                aria-label={t("Stopp {name}", { name: run.name ?? run.scriptId })}
                onClick={() => void action(run.scriptId)}>
                <IconStop size={12} />{t("Stopp")}
              </button>
            </div>
          )}</For>
        </div>
        <button type="button" class="btn btn-small script-runner-edit" onClick={() => { setOpen(false); openEditProject(id, "scripts"); }}>
          <IconSettings size={13} />{t("Rediger skript")}
        </button>
      </Popover>
    </Show>
  );
}
