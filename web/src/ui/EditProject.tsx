// Rediger prosjekt: one dialog for everything about a project. Generelt: the name,
// the icon and colour, the folder, and removing the project from the app (nothing on disk is ever
// deleted). Agent: the default model, the permission mode and the project's own instructions in
// .agentic/AGENTS.md. Scripts: saved commands and repository approval. Sources: setting origins.
import { lookupMessage, t } from "../lib/i18n";
import { createMemo, createResource, createSignal, For, onMount, Show, Suspense } from "solid-js";
import { del, get, patch, put } from "../lib/api";
import type { PermissionMode, Project, ProjectConfig, ProjectScript, ProjectScriptsSnapshot } from "../../../shared/protocol";
import { isProjectMonogram, PROJECT_COLORS, PROJECT_ICONS, suggestMonogram } from "../../../shared/protocol";
import { app, report, toast } from "../state/app";
import { isAcpWorkspace } from "../state/workspace-kind";
import { confirmDialog, pickFolder } from "./dialogs";
import { IconClose, IconFolder, IconSearch } from "./icons";
import { emojiOptions, ICON_NAMES } from "./nav-icons";
import { iconFor, ProjectGlyph } from "./ProjectGlyph";
import { AgentTab, SourcesTab } from "./ProjectSettings";
import { cleanScriptDraft, ProjectScriptsEditor, scriptProblem } from "./ProjectScriptsEditor";
import { editing, setEditing, type ProjectTab } from "./dialog-state";

// The state is in dialog-state.ts, so this file loads only when the dialog opens.
export { openEditProject, type ProjectTab } from "./dialog-state";

const TABS: Array<{ id: ProjectTab; label: string }> = [
  { id: "general", get label() { return t("Generelt"); } },
  { id: "agent", get label() { return t("Agent"); } },
  { id: "scripts", get label() { return t("Skript"); } },
  { id: "sources", get label() { return t("Kilder"); } },
];

function basename(p: string): string {
  return p.replace(/\/+$/, "").split("/").pop() || p;
}

// Icons, emoji and a monogram, a search, and the colours. Picking only changes the draft. It is used
// in Rediger prosjekt and in Innstillinger → Prosjekter. name: the project's name, for a suggested
// monogram.
type PickerTab = "icons" | "emoji" | "mono";
const MONOGRAM_LIMIT = 3;
const cleanMonogram = (text: string) => Array.from(text.replace(/[^\p{L}\p{N}]/gu, "")).slice(0, MONOGRAM_LIMIT).join("").toLocaleUpperCase();

export function IconPicker(props: { icon: string | null; color: string | null; onIcon: (icon: string | null) => void; onColor: (color: string | null) => void; name?: string }) {
  const [tab, setTab] = createSignal<PickerTab>(props.icon?.startsWith("emoji:") ? "emoji" : props.icon?.startsWith("mono:") ? "mono" : "icons");
  const [query, setQuery] = createSignal("");
  const suggested = () => suggestMonogram(props.name ?? "");
  const [mono, setMono] = createSignal(props.icon?.startsWith("mono:") ? props.icon.slice(5) : suggested());
  const icons = createMemo(() => {
    const q = query().trim().toLowerCase();
    return PROJECT_ICONS.filter((id) => !q || id.includes(q) || (ICON_NAMES[id] ?? "").includes(q));
  });
  const emojis = createMemo(() => {
    const q = query().trim().toLowerCase();
    return emojiOptions().filter(([e, words]) => !q || words.includes(q) || e === q);
  });
  const monoValid = () => isProjectMonogram(mono());
  const applyMono = () => {
    if (monoValid()) props.onIcon(`mono:${mono()}`);
  };
  const tabs = (): Array<{ id: PickerTab; label: string }> => [
    { id: "icons", label: t("Ikoner") },
    { id: "emoji", label: t("Emoji") },
    { id: "mono", label: t("Monogram") },
  ];
  const onTabKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const list = tabs();
    const at = list.findIndex((entry) => entry.id === tab());
    const next = list[(at + (event.key === "ArrowRight" ? 1 : -1) + list.length) % list.length];
    setTab(next.id);
    (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-picker-tab="${next.id}"]`)?.focus();
  };
  return (
    <div class="icon-picker" data-testid="icon-picker">
      <div class="icon-picker-tabs" role="tablist" aria-label={t("Type ikon")} onKeyDown={onTabKey}>
        <For each={tabs()}>
          {(entry) => <button type="button" role="tab" class="stats-tab" data-picker-tab={entry.id} aria-selected={tab() === entry.id} tabindex={tab() === entry.id ? 0 : -1} onClick={() => setTab(entry.id)}>{entry.label}</button>}
        </For>
        <span class="sidebar-spacer" />
        <button type="button" class="btn btn-small" disabled={!props.icon} title={t("Bruk prosjektets favicon hvis det har et, ellers en mappe")} onClick={() => props.onIcon(null)}>{t("Standard")}</button>
      </div>
      <Show when={tab() !== "mono"}>
        <label class="icon-picker-search">
          <IconSearch size={14} />
          <input class="search-input" type="search" placeholder={tab() === "emoji" ? t("Søk etter emoji") : t("Søk etter ikoner")} aria-label={t("Søk etter ikoner")} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
        </label>
      </Show>
      <div class="icon-picker-colors" role="radiogroup" aria-label={t("Farge")}>
        <button type="button" role="radio" class="swatch swatch-none" aria-checked={!props.color} aria-label={t("Automatisk farge")} title={t("Automatisk farge: valgt ut fra prosjektet")} onClick={() => props.onColor(null)} />
        <For each={PROJECT_COLORS}>
          {(c) => <button type="button" role="radio" class="swatch" aria-checked={props.color === c.id} aria-label={lookupMessage(c.label)} title={lookupMessage(c.label)} style={`--swatch:${c.value}`} onClick={() => props.onColor(c.id)} />}
        </For>
      </div>
      <Show when={tab() === "mono"}>
        <div class="icon-picker-mono" data-testid="monogram-picker">
          <ProjectGlyph project={{ icon: monoValid() ? `mono:${mono()}` : null, color: props.color }} size={36} />
          <label class="icon-picker-mono-field">
            <span>{t("Monogram")}</span>
            <input
              class="input"
              aria-label={t("Monogram")}
              value={mono()}
              autocomplete="off"
              spellcheck={false}
              placeholder={suggested() || "AB"}
              onInput={(e) => {
                const next = cleanMonogram(e.currentTarget.value);
                if (next !== e.currentTarget.value) e.currentTarget.value = next;
                setMono(next);
              }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyMono(); } }}
            />
          </label>
          <Show when={suggested() && suggested() !== mono()}>
            <button type="button" class="btn btn-small btn-quiet" title={t("Første bokstavene i prosjektnavnet")} onClick={() => setMono(suggested())}>{t("Foreslå {text}", { text: suggested() })}</button>
          </Show>
          <button type="button" class="btn btn-small" disabled={!monoValid() || props.icon === `mono:${mono()}`} onClick={applyMono}>{t("Bruk monogram")}</button>
          <p class="muted small icon-picker-mono-help">{t("Ett til tre tegn. Fargen over blir fargen på merket.")}</p>
        </div>
      </Show>
      <Show when={tab() !== "mono"}>
      <div class="icon-picker-grid" role="radiogroup" aria-label={tab() === "emoji" ? t("Emoji") : t("Ikoner")}>
        <Show
          when={tab() === "icons"}
          fallback={
            <For each={emojis()} fallback={<p class="muted small">{t("Ingen treff")}</p>}>
              {([emoji, words]) => (
                <button type="button" role="radio" class="icon-picker-cell emoji" aria-checked={props.icon === `emoji:${emoji}`} aria-label={words} title={words} onClick={() => props.onIcon(`emoji:${emoji}`)}>{emoji}</button>
              )}
            </For>
          }
        >
          <For each={icons()} fallback={<p class="muted small">{t("Ingen treff")}</p>}>
            {(id) => {
              const Icon = iconFor(id);
              const color = () => PROJECT_COLORS.find((c) => c.id === props.color)?.value;
              return (
                <button type="button" role="radio" class="icon-picker-cell" aria-checked={(props.icon ?? "folder") === id} aria-label={ICON_NAMES[id]?.split(" ")[0] ?? id} title={ICON_NAMES[id] ?? id} style={color() ? `color:${color()}` : undefined} onClick={() => props.onIcon(id)}>
                  {Icon ? Icon({ size: 18 }) : null}
                </button>
              );
            }}
          </For>
        </Show>
      </div>
      </Show>
    </div>
  );
}

function Dialog(props: { project: Project; tab: ProjectTab }) {
  let dialog!: HTMLDialogElement;
  const project = () => app.projects[props.project.id] ?? props.project;
  const [chosenTab, setTab] = createSignal<ProjectTab>(props.tab);
  const tabs = () => isAcpWorkspace() ? TABS.filter((item) => item.id !== "sources") : TABS;
  const tab = () => tabs().some((item) => item.id === chosenTab()) ? chosenTab() : "general";
  const [name, setName] = createSignal(props.project.name);
  const [icon, setIcon] = createSignal<string | null>(props.project.icon);
  const [color, setColor] = createSignal<string | null>(props.project.color);
  const [model, setModel] = createSignal<string | null>(props.project.defaultModelId ?? null);
  const [fallback, setFallback] = createSignal<string | null>(props.project.fallbackModelId ?? null);
  const [acpEngine, setAcpEngine] = createSignal<string | null>(props.project.defaultAcpEngineId ?? null);
  const [acpModel, setAcpModel] = createSignal<string | null>(props.project.defaultAcpModelId ?? null);
  const [acpFallback, setAcpFallback] = createSignal<string | null>(props.project.fallbackAcpEngineId ?? null);
  const [permission, setPermission] = createSignal<PermissionMode>(props.project.permissionMode);
  const [browserAccess, setBrowserAccess] = createSignal<boolean | null>(props.project.agentBrowserAccess ?? null);
  const [instructions, setInstructions] = createSignal<string | null>(null); // null: unchanged
  const [config, { refetch }] = createResource(
    () => !isAcpWorkspace() && props.project.id,
    (id) => get<ProjectConfig>(`/api/projects/${id}/config`),
  );
  const scriptEndpoint = `/api/projects/${props.project.id}/scripts`;
  const [requestedScripts, setRequestedScripts] = createSignal(props.tab === "scripts");
  const [scriptSnapshot, { mutate: setScriptSnapshot, refetch: refetchScripts }] =
    createResource(requestedScripts, () => get<ProjectScriptsSnapshot>(scriptEndpoint));
  const [scriptDraft, setScriptDraft] = createSignal<ProjectScript[]>();
  const [trustHash, setTrustHash] = createSignal<string | null>();
  const [invalidScript, setInvalidScript] = createSignal<{ id: string }>();
  const selectTab = (next: ProjectTab) => {
    if (next === "scripts") setRequestedScripts(true);
    setTab(next);
  };
  const [picking, setPicking] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const close = () => setEditing(null);
  onMount(() => dialog.showModal());

  const save = async () => {
    if (busy()) return;
    if (!name().trim()) {
      setTab("general");
      return toast(t("Navnet kan ikke være tomt."));
    }
    const drafts = scriptDraft();
    const invalid = drafts?.find((script) => scriptProblem(script));
    if (invalid) {
      selectTab("scripts");
      setInvalidScript({ id: invalid.id });
      return toast(scriptProblem(invalid)!);
    }
    setBusy(true);
    try {
      if (drafts !== undefined || trustHash() !== undefined) {
        try {
          const saved = await put<ProjectScriptsSnapshot>(scriptEndpoint, { scripts: drafts && cleanScriptDraft(drafts), trustRepoHash: trustHash() });
          setScriptDraft(undefined);
          setTrustHash(undefined);
          setInvalidScript(undefined);
          setScriptSnapshot(saved);
        } catch (err) {
          selectTab("scripts");
          throw err;
        }
      }
      const body: Partial<Project> = { name: name().trim(), icon: icon(), color: color() };
      if (!isAcpWorkspace() && model() !== (project().defaultModelId ?? null)) body.defaultModelId = model();
      if (!isAcpWorkspace() && fallback() !== (project().fallbackModelId ?? null)) body.fallbackModelId = fallback();
      if (isAcpWorkspace() && (acpEngine() !== (project().defaultAcpEngineId ?? null) || acpModel() !== (project().defaultAcpModelId ?? null))) {
        body.defaultAcpEngineId = acpEngine();
        body.defaultAcpModelId = acpModel();
      }
      if (isAcpWorkspace() && acpFallback() !== (project().fallbackAcpEngineId ?? null)) body.fallbackAcpEngineId = acpFallback();
      if (permission() !== project().permissionMode) body.permissionMode = permission();
      if (!isAcpWorkspace() && browserAccess() !== (project().agentBrowserAccess ?? null)) body.agentBrowserAccess = browserAccess();
      await patch(`/api/projects/${props.project.id}`, body);
      if (!isAcpWorkspace() && instructions() !== null && instructions() !== (config()?.project.agentsMd ?? "")) {
        await put(`/api/projects/${props.project.id}/instructions`, { text: instructions() ?? "" });
        toast(t("Lagret .agentic/AGENTS.md."), "info");
      }
      close();
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  };
  const move = async () => {
    const folder = await pickFolder(project().path);
    if (!folder || folder === project().path) return;
    try {
      await patch(`/api/projects/${props.project.id}`, { path: folder });
      void refetch();
      setTrustHash(undefined);
      if (requestedScripts()) void refetchScripts();
      toast(t("Prosjektmappen er byttet."), "info");
    } catch (err) {
      report(err);
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({ title: t("Fjerne prosjektet?"), text: t("«{name}» og trådene fjernes fra appen. Mappen og filene på disken røres aldri.", { name: project().name }), confirm: t("Fjern"), danger: true });
    if (!ok) return;
    try {
      await del(`/api/projects/${props.project.id}`);
      close();
    } catch (err) {
      report(err);
    }
  };
  const onTabKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const items = tabs();
    const at = items.findIndex((item) => item.id === tab());
    const next = items[(at + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length];
    selectTab(next.id);
    dialog.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  };

  return (
    <dialog ref={dialog} class="dialog edit-project" aria-label={t("Rediger prosjekt")} onCancel={(e) => { if (picking()) { e.preventDefault(); setPicking(false); } else close(); }}>
      <div class="dialog-head">
        <h2>{t("Rediger prosjekt")}</h2>
        <button type="button" class="icon-button" aria-label={t("Lukk")} onClick={close}><IconClose size={15} /></button>
      </div>
      <div class="edit-project-tabs" role="tablist" aria-label={t("Del av prosjektet")} onKeyDown={onTabKey}>
        <For each={tabs()}>
          {(t) => (
            <button type="button" role="tab" class="edit-project-tab" data-tab={t.id} aria-selected={tab() === t.id} tabindex={tab() === t.id ? 0 : -1} onClick={() => selectTab(t.id)}>{t.label}</button>
          )}
        </For>
      </div>
      <div class="edit-project-body" role="tabpanel" aria-label={TABS.find((t) => t.id === tab())!.label}>
        <Show when={tab() === "general"}>
          <div class="edit-project-name">
            <button type="button" class="edit-project-glyph" aria-label={t("Velg ikon")} title={t("Velg ikon og farge")} aria-expanded={picking()} onClick={() => setPicking(!picking())}>
              <ProjectGlyph project={{ id: props.project.id, icon: icon(), color: color() }} size={18} />
            </button>
            <input class="edit-project-input" aria-label={t("Navn")} value={name()} onInput={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && void save()} />
          </div>
          <Show when={picking()}>
            <IconPicker icon={icon()} color={color()} onIcon={setIcon} onColor={setColor} name={name()} />
          </Show>
          <div class="edit-project-label">{t("Kildemappe")}</div>
          <div class="edit-project-folders">
            <div class="edit-project-folder" title={project().path}>
              <IconFolder size={15} />
              <span class="edit-project-folder-name">{basename(project().path)}</span>
              <span class="edit-project-folder-path"><bdo dir="ltr">{project().path}</bdo></span>
              <button type="button" class="btn btn-small" onClick={move}>{t("Bytt mappe…")}</button>
            </div>
          </div>
        </Show>
        <Show when={tab() === "agent"}>
          <AgentTab
            model={model()}
            onModel={setModel}
            fallback={fallback()}
            onFallback={setFallback}
            acpEngine={acpEngine()}
            acpModel={acpModel()}
            onAcp={(engine, chosen) => { setAcpEngine(engine); setAcpModel(chosen); }}
            acpFallback={acpFallback()}
            onAcpFallback={setAcpFallback}
            permission={permission()}
            onPermission={setPermission}
            browserAccess={browserAccess()}
            onBrowserAccess={setBrowserAccess}
            instructions={instructions() ?? config()?.project.agentsMd ?? ""}
            onInstructions={setInstructions}
          />
        </Show>
        <Show when={tab() === "scripts"}>
          {/* Its own boundary: the outer Suspense would take the open dialog out of the page and back,
              and a <dialog> put back that way is no longer modal. */}
          <Show when={scriptSnapshot.error} fallback={<Suspense fallback={<p class="muted" role="status">{t("Laster skript …")}</p>}>
            <Show when={scriptSnapshot()}>
              {(snapshot) => <ProjectScriptsEditor
                snapshot={snapshot()}
                scripts={scriptDraft() ?? snapshot().scripts.filter((script) => script.source !== "repo")}
                trustHash={trustHash()}
                onScripts={setScriptDraft}
                onTrustHash={setTrustHash}
                invalid={invalidScript()}
              />}
            </Show>
          </Suspense>}><p class="muted" role="status">{scriptSnapshot.error?.message}</p></Show>
        </Show>
        <Show when={tab() === "sources"}>
          <SourcesTab config={config()} />
        </Show>
      </div>
      <div class="edit-project-actions">
        <button type="button" class="btn btn-quiet-danger edit-project-remove" onClick={remove}>{t("Fjern prosjektet…")}</button>
        <span class="sidebar-spacer" />
        <button type="button" class="btn" onClick={close}>{t("Avbryt")}</button>
        <button type="button" class="btn btn-primary" disabled={busy()} onClick={save}>{t("Lagre")}</button>
      </div>
    </dialog>
  );
}

export function EditProjectHost() {
  const target = createMemo(() => {
    const e = editing();
    const project = e ? app.projects[e.id] : undefined;
    return project && e ? { project, tab: e.tab } : undefined;
  }, undefined, { equals: (a, b) => a?.project.id === b?.project.id && a?.tab === b?.tab });
  return (
    <Show when={target()} keyed>
      {(t) => <Dialog project={t.project} tab={t.tab} />}
    </Show>
  );
}
