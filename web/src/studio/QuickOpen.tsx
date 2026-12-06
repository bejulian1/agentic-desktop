import { t } from "../lib/i18n";
import { createEffect, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { MentionItem } from "../../../shared/protocol";
import { get } from "../lib/api";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import { IconSearch } from "../ui/icons";

const MAX_ITEMS = 40;

// Kode Studio's Quick Open (Ctrl+P): recent tabs first, then the project's files by fuzzy match.
// A combobox over a listbox; Enter opens, Escape closes and gives focus back.
export function QuickOpen(props: { projectId: string; recent: () => string[]; onOpen: (path: string) => void; onClose: () => void }) {
  const id = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [found, setFound] = createSignal<string[] | null>(null);
  const [active, setActive] = createSignal(0);
  const [failed, setFailed] = createSignal("");
  const returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let input!: HTMLInputElement;
  let list!: HTMLUListElement;
  let request = 0;
  let opened = false;

  const items = () => (query().trim() ? found() ?? [] : props.recent()).slice(0, MAX_ITEMS);

  createEffect(() => {
    const value = query().trim();
    const generation = ++request;
    setActive(0);
    setFailed("");
    if (!value) { setFound(null); return; }
    let controller: AbortController | undefined;
    const timer = setTimeout(() => {
      controller = new AbortController();
      void get<MentionItem[]>(`/api/projects/${props.projectId}/mentions?kind=file&q=${encodeURIComponent(value)}`, { signal: controller.signal }).then((rows) => {
        if (generation === request) setFound(rows.flatMap((row) => (row.kind === "file" && row.path ? [row.path] : [])));
      }).catch((err) => {
        if (controller?.signal.aborted) return;
        if (generation === request) { setFound([]); setFailed((err as Error).message); }
      });
    }, 90);
    onCleanup(() => { clearTimeout(timer); controller?.abort(); });
  });

  createEffect(() => {
    const index = active();
    items();
    queueMicrotask(() => list?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" }));
  });

  const close = () => {
    request++;
    props.onClose();
    queueMicrotask(() => { if (!opened && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true }); });
  };
  const open = (path: string | undefined) => {
    if (!path) return;
    opened = true;
    props.onOpen(path);
    close();
  };

  onMount(() => queueMicrotask(() => input?.focus()));

  const onKeyDown = (event: KeyboardEvent) => {
    const count = items().length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (count) setActive((active() + (event.key === "ArrowDown" ? 1 : -1) + count) % count);
    } else if (event.key === "Enter") {
      event.preventDefault();
      open(items()[active()]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") {
      event.preventDefault(); // The field is the dialog's only stop; arrows move in the list.
    }
  };

  const name = (path: string) => path.split("/").at(-1) ?? path;
  const folder = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

  return (
    <Portal>
      <div
        class="studio-quick-open-backdrop"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            close();
          }
        }}
      >
        <div
          class="studio-quick-open"
          role="dialog"
          aria-modal="true"
          aria-label={t("Åpne fil raskt")}
          data-testid="studio-quick-open"
          onKeyDown={onKeyDown}
          onPointerDown={(event) => {
            if (event.target !== input) {
              event.preventDefault();
              input?.focus();
            }
          }}
        >
          <label class="studio-quick-open-field">
            <IconSearch size={14} />
            <input
              ref={input}
              role="combobox"
              aria-label={t("Søk etter fil")}
              aria-autocomplete="list"
              aria-expanded={items().length > 0}
              aria-controls={`${id}-list`}
              aria-activedescendant={items().length ? `${id}-${active()}` : undefined}
              placeholder={t("Skriv et filnavn…")}
              autocomplete="off"
              spellcheck={false}
              value={query()}
              onInput={(event) => setQuery(event.currentTarget.value)}
            />
            <kbd>Esc</kbd>
          </label>
          <Show when={!query().trim() && items().length}>
            <div id={`${id}-heading`} class="studio-quick-open-heading">{t("Nylig åpnet")}</div>
          </Show>
          <ul
            ref={list}
            id={`${id}-list`}
            role="listbox"
            aria-labelledby={!query().trim() && items().length ? `${id}-heading` : undefined}
            aria-label={query().trim() || !items().length ? t("Filer") : undefined}
            class="studio-quick-open-list"
          >
            <For each={items()}>
              {(path, index) => (
                <li
                  id={`${id}-${index()}`}
                  role="option"
                  data-index={index()}
                  data-path={path}
                  aria-selected={index() === active()}
                  title={path}
                  onPointerMove={() => setActive(index())}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => open(path)}
                >
                  <FileTypeIcon name={path} size={15} />
                  <span class="studio-quick-open-name">{name(path)}</span>
                  <span class="studio-quick-open-folder">{folder(path)}</span>
                </li>
              )}
            </For>
          </ul>
          <Show when={!items().length}>
            <p class="studio-quick-open-empty" role="status">
              {failed() || (query().trim() ? (found() === null ? t("Søker…") : t("Ingen filer funnet")) : t("Skriv for å søke i prosjektets filer"))}
            </p>
          </Show>
        </div>
      </div>
    </Portal>
  );
}
