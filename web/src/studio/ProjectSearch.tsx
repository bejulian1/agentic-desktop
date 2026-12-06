import { plural, t } from "../lib/i18n";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import type { ProjectSearchMatch, ProjectSearchResult } from "../../../shared/protocol";
import { get } from "../lib/api";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { IconClose, IconSearch } from "../ui/icons";

const MIN_QUERY = 2;

// Window a long preview around the first match so hits far into a line remain visible in the
// narrow search sidebar, then split into plain text and <mark> parts.
function highlight(preview: string, query: string) {
  const parts: Array<{ text: string; hit: boolean }> = [];
  const needle = query.toLowerCase();
  let view = preview;
  if (needle) {
    const first = view.toLowerCase().indexOf(needle);
    if (first > 18) view = `…${view.slice(first - 10)}`;
  }
  const lower = view.toLowerCase();
  let at = 0;
  for (let found = lower.indexOf(needle); needle && found !== -1; found = lower.indexOf(needle, found + needle.length)) {
    if (found > at) parts.push({ text: view.slice(at, found), hit: false });
    parts.push({ text: view.slice(found, found + needle.length), hit: true });
    at = found + needle.length;
  }
  if (at < view.length) parts.push({ text: view.slice(at), hit: false });
  return parts;
}

// Kode Studio's Søk (Ctrl+Shift+F): literal text across the project, grouped by file. A hit opens
// the file at its line.
export function ProjectSearch(props: { projectId: string; disabled: boolean; ref: (input: HTMLInputElement) => void; onOpen: (match: ProjectSearchMatch) => void }) {
  const [query, setQuery] = createSignal("");
  const [result, setResult] = createSignal<(ProjectSearchResult & { query: string }) | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal("");
  let list!: HTMLDivElement;
  let input: HTMLInputElement | undefined;
  let request = 0;

  createEffect(() => {
    const value = query();
    const generation = ++request;
    setFailed("");
    if (value.trim().length < MIN_QUERY || props.disabled) { setResult(null); setBusy(false); return; }
    setBusy(true);
    let controller: AbortController | undefined;
    const timer = setTimeout(() => {
      controller = new AbortController();
      void get<ProjectSearchResult>(`/api/projects/${props.projectId}/search?q=${encodeURIComponent(value)}`, { signal: controller.signal }).then((found) => {
        if (generation === request) setResult({ ...found, query: value });
      }).catch((err) => {
        if (controller?.signal.aborted) return;
        if (generation === request) { setResult(null); setFailed((err as Error).message); }
      }).finally(() => { if (generation === request) setBusy(false); });
    }, 180);
    onCleanup(() => { clearTimeout(timer); controller?.abort(); });
  });
  onCleanup(() => { request++; });

  const groups = createMemo(() => {
    const byFile = new Map<string, ProjectSearchMatch[]>();
    for (const match of result()?.matches ?? []) byFile.set(match.path, [...(byFile.get(match.path) ?? []), match]);
    return [...byFile].map(([path, matches]) => ({ path, matches }));
  });

  const hits = () => [...list.querySelectorAll<HTMLButtonElement>(".studio-search-hit")];
  const move = (event: KeyboardEvent, from: HTMLElement | null) => {
    const all = hits();
    if (!all.length) return;
    const index = from ? all.indexOf(from as HTMLButtonElement) : -1;
    let next = -1;
    if (event.key === "ArrowDown") next = Math.min(all.length - 1, index + 1);
    else if (event.key === "ArrowUp") next = index - 1;
    else if (event.key === "Home" && from) next = 0;
    else if (event.key === "End" && from) next = all.length - 1;
    else return;
    event.preventDefault();
    if (next < 0) input?.focus();
    else all[next].focus();
  };

  const status = () => {
    const found = result();
    if (failed()) return failed();
    if (query().trim().length < MIN_QUERY) return t("Skriv minst 2 tegn for å søke i alle filer.");
    if (busy() && !found) return t("Søker…");
    if (!found?.matches.length) return t("Ingen treff");
    const files = groups().length;
    const matchText = found.matches.length === 1 ? t("1 treff") : t("{count} treff", { count: found.matches.length });
    const fileText = plural(files, "{count} fil", "{count} filer");
    const text = t("{matches} i {files}", { matches: matchText, files: fileText });
    return found.truncated ? `${text} · ${t("Viser de første treffene. Snevre inn søket for å se alt.")}` : text;
  };

  return (
    <div class="studio-project-search" data-testid="studio-project-search">
      <label class="studio-file-filter">
        <IconSearch size={13} />
        <input
          ref={(element) => { input = element; props.ref(element); }}
          aria-label={t("Søk i prosjektet")}
          placeholder={t("Søk i alle filer…")}
          value={query()}
          disabled={props.disabled}
          spellcheck={false}
          maxLength={200}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query()) { event.preventDefault(); setQuery(""); }
            else if (event.key === "ArrowDown") move(event, null);
            else if (event.key === "Enter") { event.preventDefault(); hits()[0]?.click(); }
          }}
        />
        <Show when={query()}>
          <button type="button" class="icon-button" aria-label={t("Tøm søket")} title={t("Tøm søket")} onClick={() => setQuery("")}><IconClose size={11} /></button>
        </Show>
      </label>
      <p class="studio-search-summary" role="status" aria-live="polite" classList={{ busy: busy() }}>{status()}</p>
      <div ref={list} class="studio-search-results" data-testid="studio-search-results" onKeyDown={(event) => move(event, event.target as HTMLElement)}>
        <For each={groups()}>
          {(group) => (
            <div class="studio-search-group" role="group" aria-label={group.path} data-path={group.path}>
              <header title={group.path}>
                <FileTypeIcon name={group.path} size={14} />
                <span class="studio-search-name">{group.path.split("/").at(-1)}</span>
                <span class="studio-search-dir">{group.path.includes("/") ? group.path.slice(0, group.path.lastIndexOf("/")) : ""}</span>
                <span class="studio-search-count-badge">{group.matches.length}</span>
              </header>
              <For each={group.matches}>
                {(match) => (
                  <button
                    type="button"
                    class="studio-search-hit"
                    data-path={match.path}
                    data-line={match.line}
                    aria-label={t("{path}, linje {line}: {text}", { path: match.path, line: match.line, text: match.preview })}
                    onClick={() => props.onOpen(match)}
                  >
                    <span class="studio-search-line">{match.line}</span>
                    <span class="studio-search-preview">
                      <For each={highlight(match.preview, result()?.query ?? "")}>
                        {(part) => (part.hit ? <mark>{part.text}</mark> : part.text)}
                      </For>
                    </span>
                  </button>
                )}
              </For>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
