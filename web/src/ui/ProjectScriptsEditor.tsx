import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { PROJECT_SCRIPT_ICONS, type ProjectScript, type ProjectScriptIcon, type ProjectScriptsSnapshot } from "../../../shared/protocol";
import { lookupMessage, t } from "../lib/i18n";
import { IconArrowDown, IconChevronDown, IconPlus, IconTrash } from "./icons";
import { ScriptIcon } from "./project-script-icons";

const iconNames = (): Record<ProjectScriptIcon, string> => ({
  play: t("Kjør"), test: t("Test"), lint: t("Lint"), build: t("Bygg"),
  configure: t("Konfigurer"), debug: t("Feilsøk"),
});

const options = () => [
  { key: "runOnWorktreeCreate", label: t("Kjør når et arbeidstre opprettes") },
  { key: "runOnSettle", label: t("Kjør når siste tråd ferdigstilles") },
  { key: "stopOnSettle", label: t("Stopp når siste tråd ferdigstilles") },
  { key: "async", label: t("Fortsett uten å vente på skriptet") },
  { key: "autoOpenPreview", label: t("Åpne forhåndsvisning automatisk") },
] as const;

// The server checks the same rules. Here they point at the script to fix before anything is sent.
export function scriptProblem(script: ProjectScript): string | undefined {
  if (!script.name.trim()) return t("Skriptet mangler navn.");
  if (!script.command.trim()) return t("Skriptet mangler kommando.");
  if (script.autoOpenPreview && script.previewUrl?.trim()) {
    const url = URL.parse(script.previewUrl.trim());
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return t("Forhåndsvisningsadressen må begynne med http:// eller https://.");
    }
  }
}

// What is saved: a preview address only for scripts that open a preview.
export function cleanScriptDraft(scripts: ProjectScript[]): ProjectScript[] {
  return scripts.map(({ previewUrl, ...script }) => {
    const url = script.autoOpenPreview ? previewUrl?.trim() : undefined;
    return url ? { ...script, previewUrl: url } : script;
  });
}

export function ProjectScriptsEditor(props: {
  snapshot: ProjectScriptsSnapshot;
  scripts: ProjectScript[];
  onScripts: (scripts: ProjectScript[]) => void;
  trustHash?: string | null;
  onTrustHash: (hash: string | null) => void;
  // Set after Lagre found a problem: that script opens and every problem is shown.
  invalid?: { id: string };
}) {
  const [expanded, setExpanded] = createSignal<string>();
  createEffect(on(() => props.invalid, (invalid) => {
    if (!invalid) return;
    setExpanded(invalid.id);
    queueMicrotask(() => document.querySelector<HTMLElement>(`#project-script-${CSS.escape(invalid.id)} [aria-invalid="true"]`)?.focus());
  }));
  const ids = createMemo(() => props.scripts.map((script) => script.id));
  const repo = createMemo(() => {
    const repo = props.snapshot.repo;
    return repo && "hash" in repo ? repo : undefined;
  });
  const repoError = () => {
    const status = props.snapshot.repo;
    return status && "error" in status ? status.error : undefined;
  };
  const canAdd = () => props.scripts.length < 40;
  const add = (preset?: ProjectScript) => {
    if (!canAdd()) return;
    const script = { name: "", command: "", icon: "play" as const, ...preset, id: crypto.randomUUID() };
    props.onScripts([...props.scripts, script]);
    setExpanded(script.id);
    queueMicrotask(() => document.getElementById(`project-script-name-${script.id}`)?.focus());
  };
  const edit = (id: string, patch: Partial<ProjectScript>) => {
    props.onScripts(props.scripts.map((script) => script.id === id ? { ...script, ...patch } : script));
  };
  const move = (index: number, delta: number) => {
    const scripts = [...props.scripts];
    const [script] = scripts.splice(index, 1);
    scripts.splice(index + delta, 0, script);
    props.onScripts(scripts);
  };

  return (
    <div class="project-scripts-editor">
      <div class="project-scripts-toolbar">
        <button type="button" class="btn btn-small" disabled={!canAdd()} onClick={() => add()}><IconPlus size={14} />{t("Legg til skript")}</button>
        <Show when={props.snapshot.suggestions.length}>
          <select class="input" aria-label={t("Legg til fra forslag")} value="" disabled={!canAdd()} onChange={(e) => {
              const preset = props.snapshot.suggestions.find((item) => item.id === e.currentTarget.value);
              if (preset) add(preset);
              e.currentTarget.value = "";
            }}>
              <option value="" disabled>{t("Legg til fra forslag")}</option>
              <For each={props.snapshot.suggestions}>
                {(preset) => <option value={preset.id} disabled={props.scripts.some((script) => script.command === preset.command)}>{preset.command}</option>}
              </For>
          </select>
        </Show>
      </div>
      <For each={ids()} fallback={<p class="muted">{t("Ingen lagrede skript.")}</p>}>
        {(id, index) => {
          const script = () => props.scripts[index()];
          const name = () => script()?.name || t("Nytt skript");
          const problem = () => props.invalid && script() ? scriptProblem(script()) : undefined;
          const missing = (field: "name" | "command") => !!problem() && !script()?.[field].trim();
          const badUrl = () => !!problem() && !missing("name") && !missing("command");
          return (
            <div class="project-script-card" id={`project-script-${id}`} classList={{ invalid: !!problem() }}>
              <div class="project-script-head">
                <button type="button" class="project-script-summary" aria-expanded={expanded() === id} onClick={() => setExpanded(expanded() === id ? undefined : id)}>
                  <ScriptIcon icon={script()?.icon ?? "play"} /><span>{name()}</span><IconChevronDown size={12} />
                </button>
                <Show when={problem()}>{(text) => <span class="project-script-problem" role="alert">{text()}</span>}</Show>
                <button type="button" class="icon-button" aria-label={t("Flytt opp")} disabled={index() === 0} onClick={() => move(index(), -1)}><span class="script-arrow-up"><IconArrowDown size={14} /></span></button>
                <button type="button" class="icon-button" aria-label={t("Flytt ned")} disabled={index() === props.scripts.length - 1} onClick={() => move(index(), 1)}><IconArrowDown size={14} /></button>
                <button type="button" class="icon-button" aria-label={t("Slett {name}", { name: name() })} onClick={() => props.onScripts(props.scripts.filter((item) => item.id !== id))}><IconTrash size={14} /></button>
              </div>
              <Show when={expanded() === id && script()}>
                <div class="project-script-fields">
                  <div class="project-script-name-icon">
                    <label>{t("Navn")}<input id={`project-script-name-${id}`} class="input" maxLength={60} aria-invalid={missing("name")} value={script().name} onInput={(e) => edit(id, { name: e.currentTarget.value })} /></label>
                    <label>{t("Ikon")}<select class="input" value={script().icon} onChange={(e) => edit(id, { icon: e.currentTarget.value as ProjectScriptIcon })}>
                      <For each={PROJECT_SCRIPT_ICONS}>{(icon) => <option value={icon}>{iconNames()[icon]}</option>}</For>
                    </select></label>
                  </div>
                  <label>{t("Kommando")}<textarea class="input mono" rows={2} maxLength={4000} aria-invalid={missing("command")} value={script().command} onInput={(e) => edit(id, { command: e.currentTarget.value })} /></label>
                  <div class="project-script-flags">
                    <For each={options()}>{({ key, label }) => (
                      <label><input type="checkbox" checked={!!script()[key]} onChange={(e) => edit(id, { [key]: e.currentTarget.checked })} />{label}</label>
                    )}</For>
                  </div>
                  <Show when={script().autoOpenPreview}>
                    <label>{t("Forhåndsvisningsadresse (valgfri)")}
                      <input class="input mono" type="url" maxLength={2048} aria-invalid={badUrl()} placeholder="http://localhost:3000" value={script().previewUrl ?? ""} onInput={(e) => edit(id, { previewUrl: e.currentTarget.value })} />
                    </label>
                  </Show>
                </div>
              </Show>
            </div>
          );
        }}
      </For>
      <Show when={repoError()}>{(error) => <p class="muted" role="status">{lookupMessage(error())}</p>}</Show>
      <Show when={repo()}>
          {(review) => (
            <details class="project-script-card project-script-review">
              <summary>
                <span>.agentic/scripts.json</span>
                <span class="pill">{(props.trustHash === undefined ? review().trusted : props.trustHash === review().hash) ? t("Godkjent") : t("Ikke godkjent")}</span>
              </summary>
              <ul>
                <For each={props.snapshot.scripts.filter((script) => script.source === "repo")}>{(script) => (
                  <li>
                    <strong>{script.name}</strong>
                    <code>{script.command}</code>
                    <small>{options().filter(({ key }) => script[key]).map(({ label }) => label).join(" · ")}</small>
                    <Show when={script.autoOpenPreview && script.previewUrl}><code>{script.previewUrl}</code></Show>
                  </li>
                )}</For>
              </ul>
              <label class="project-script-trust"><input
                type="checkbox"
                checked={props.trustHash === undefined ? review().trusted : props.trustHash === review().hash}
                onChange={(e) => props.onTrustHash(e.currentTarget.checked ? review().hash : null)}
              />{t("Tillat automatisk kjøring av denne filversjonen i prosjektet og nye arbeidstrær med samme skriptfil.")}</label>
            </details>
          )}
      </Show>
    </div>
  );
}
