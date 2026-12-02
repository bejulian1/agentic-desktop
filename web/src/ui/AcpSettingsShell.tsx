import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show, Suspense, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { rememberFocus } from "../lib/focus";
import { t } from "../lib/i18n";
import { welcomeView } from "../state/welcome";
import { IconBack, IconClose, IconCode, IconMonitor, IconSearch } from "./icons";
import { ACP_SETTINGS_GROUPS, searchAcpSettings, type AcpSettingsGroupId, type AcpSettingsTabId } from "./settings/acp-search";
import "../styles/acp-settings-shell.css";

export type { AcpSettingsGroupId, AcpSettingsTabId } from "./settings/acp-search";

export interface AcpSettingsTabSpec {
  id: AcpSettingsTabId;
  group: AcpSettingsGroupId;
  label: string;
  icon: (props: { size?: number }) => JSX.Element;
  badge?: () => string | number | null;
  badgeTone?: () => "ok" | "accent" | "warn" | "neutral";
  render: () => JSX.Element;
}

export interface AcpSettingsShellProps {
  tabs: readonly AcpSettingsTabSpec[];
  activeId: AcpSettingsTabId;
  onSelect: (id: AcpSettingsTabId) => void;
  onClose: () => void;
  onSwitchToApi: () => void;
  onOpenStartScreen: () => void;
  switchingWorkspace: boolean;
}

export function AcpSettingsShell(props: AcpSettingsShellProps) {
  let page!: HTMLDivElement;
  let body!: HTMLDivElement;
  let back!: HTMLButtonElement;
  let input!: HTMLInputElement;
  const resultId = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [highlight, setHighlight] = createSignal(0);
  const searching = () => query().trim().length > 0;
  const active = createMemo(() => props.tabs.find((tab) => tab.id === props.activeId) ?? props.tabs[0]);
  const results = createMemo(() => searchAcpSettings(query()).flatMap((entry) => {
    const tab = props.tabs.find((item) => item.id === entry.id);
    return tab ? [tab] : [];
  }));
  const groupLabel = (id: AcpSettingsGroupId) => ACP_SETTINGS_GROUPS.find((group) => group.id === id)?.label ?? "";
  const clearSearch = () => { setQuery(""); setHighlight(0); };
  const select = (id: AcpSettingsTabId, focusContent = false) => {
    clearSearch();
    props.onSelect(id);
    if (focusContent) queueMicrotask(() => body.focus({ preventScroll: true }));
  };
  const layerOpen = () => welcomeView() || [...document.querySelectorAll<HTMLElement>(
    'dialog[open], [role="dialog"], .popover, .context-menu, [role="menu"], [popover]:popover-open',
  )].some((element) => !element.closest('[hidden], [inert], [aria-hidden="true"]') && element.getClientRects().length > 0);
  const revealActive = () => page.querySelector<HTMLElement>('.acp-shell-groups [aria-current="page"]')
    ?.scrollIntoView({ block: "nearest", inline: "nearest" });

  onCleanup(rememberFocus());
  onMount(() => {
    back.focus({ preventScroll: true });
    // A menu registered before this shell may remove itself without preventing the event.
    // Remember layers at dispatch time so the same Escape cannot also close Settings.
    const blockedKeys = new WeakSet<KeyboardEvent>();
    const captureKey = (event: KeyboardEvent) => {
      if ((event.key === "Escape" || event.key === "/") && layerOpen()) blockedKeys.add(event);
    };
    // Run in the bubbling phase: controls can consume Escape before the shell sees it.
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || blockedKeys.has(event) || layerOpen()) return;
      const target = event.target instanceof Element ? event.target : null;
      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey &&
        !target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) {
        event.preventDefault();
        input.focus({ preventScroll: true });
      } else if (event.key === "Escape") {
        event.preventDefault();
        if (query()) {
          clearSearch();
          input.focus({ preventScroll: true });
        } else props.onClose();
      }
    };
    document.addEventListener("keydown", captureKey, true);
    document.addEventListener("keydown", onKey);
    let resizeFrame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(revealActive);
    });
    observer.observe(page);
    onCleanup(() => {
      document.removeEventListener("keydown", captureKey, true);
      document.removeEventListener("keydown", onKey);
      observer.disconnect();
      cancelAnimationFrame(resizeFrame);
    });
  });
  createEffect(() => {
    props.activeId;
    body.scrollTop = 0;
    const frame = requestAnimationFrame(revealActive);
    onCleanup(() => cancelAnimationFrame(frame));
  });
  createEffect(() => { query(); setHighlight(0); });
  createEffect(() => { const count = results().length; setHighlight((index) => Math.min(index, Math.max(0, count - 1))); });
  createEffect(() => {
    const index = highlight();
    if (!searching()) return;
    const frame = requestAnimationFrame(() => document.getElementById(`${resultId}-${index}`)?.scrollIntoView({ block: "nearest" }));
    onCleanup(() => cancelAnimationFrame(frame));
  });
  const searchKey: JSX.EventHandler<HTMLInputElement, KeyboardEvent> = (event) => {
    if (event.isComposing) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && results().length) {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((index) => (index + delta + results().length) % results().length);
    } else if (event.key === "Enter" && searching()) {
      event.preventDefault();
      const tab = results()[highlight()] ?? results()[0];
      if (tab) select(tab.id, true);
    }
  };
  const navKey: JSX.EventHandler<HTMLDivElement, KeyboardEvent> = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button[data-acp-tab]")];
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      event.key === "ArrowDown" || event.key === "ArrowRight" ? (index + 1) % buttons.length :
      event.key === "ArrowUp" || event.key === "ArrowLeft" ? (index - 1 + buttons.length) % buttons.length : -1;
    if (next < 0) return;
    event.preventDefault();
    buttons[next].focus({ preventScroll: true });
    buttons[next].scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const Badge = (badgeProps: { tab: AcpSettingsTabSpec }) => <Show when={badgeProps.tab.badge?.() != null}>
    <span class="acp-shell-badge" data-tone={badgeProps.tab.badgeTone?.() ?? "neutral"}>{badgeProps.tab.badge?.()}</span>
  </Show>;

  return <div class="settings-page acp-settings acp-settings-shell" ref={page} role="region" aria-label={t("Innstillinger")} data-testid="acp-settings">
    <aside class="acp-shell-sidebar">
      <div class="acp-shell-top">
        <button type="button" class="acp-shell-button acp-shell-back" ref={back} onClick={() => props.onClose()}>
          <IconBack size={16} /><span>{t("Tilbake til appen")}</span>
        </button>
        <div class="acp-shell-search">
          <IconSearch size={15} />
          <input ref={input} type="text" role="combobox" autocomplete="off" spellcheck={false}
            aria-label={t("Søk i innstillinger")} placeholder={t("Søk i innstillinger")}
            aria-autocomplete="list" aria-expanded={searching()} aria-controls={searching() ? resultId : undefined}
            aria-activedescendant={searching() && results().length ? `${resultId}-${highlight()}` : undefined}
            value={query()} onInput={(event) => setQuery(event.currentTarget.value)} onKeyDown={searchKey} />
          <Show when={query()} fallback={<kbd aria-hidden="true">/</kbd>}>
            <button type="button" class="acp-shell-clear" aria-label={t("Tøm søket")} title={t("Tøm søket")}
              onClick={() => { clearSearch(); input.focus({ preventScroll: true }); }}><IconClose size={13} /></button>
          </Show>
        </div>
      </div>
      <nav class="acp-shell-navigation" aria-label={t("Innstillinger")}>
        <Show when={searching()} fallback={
          <div class="acp-shell-groups" onKeyDown={navKey}>
            <For each={ACP_SETTINGS_GROUPS}>{(group) => <Show when={props.tabs.some((tab) => tab.group === group.id)}>
              <section class="acp-shell-group" aria-label={group.label}>
                <h2 class="acp-shell-group-title">{group.label}</h2>
                <div class="acp-shell-group-items"><For each={props.tabs.filter((tab) => tab.group === group.id)}>{(tab) =>
                  <button type="button" class="acp-shell-button acp-shell-tab" data-acp-tab={tab.id}
                    aria-current={active()?.id === tab.id ? "page" : undefined} onClick={() => select(tab.id)}>
                    <tab.icon size={17} /><span class="acp-shell-label">{tab.label}</span><Badge tab={tab} />
                  </button>
                }</For></div>
              </section>
            </Show>}</For>
          </div>
        }>
          <div class="acp-shell-search-results">
            <p class="acp-shell-result-count" role="status">{t("{count} treff", { count: results().length })}</p>
            <ul id={resultId} class="acp-shell-results" role="listbox" aria-label={t("Søkeresultater")}>
              <For each={results()}>{(tab, index) =>
                <li id={`${resultId}-${index()}`} class="acp-shell-result" role="option" aria-selected={highlight() === index()}
                  onMouseDown={(event) => event.preventDefault()} onMouseMove={() => setHighlight(index())} onClick={() => select(tab.id, true)}>
                  <tab.icon size={17} /><span class="acp-shell-result-copy"><strong>{tab.label}</strong><span>{groupLabel(tab.group)}</span></span><Badge tab={tab} />
                </li>
              }</For>
            </ul>
            <Show when={!results().length}><p class="acp-shell-empty">{t("Ingen innstillinger passer til «{query}».", { query: query().trim() })}</p></Show>
          </div>
        </Show>
      </nav>
      <footer class="acp-shell-footer" aria-busy={props.switchingWorkspace}>
        <button type="button" class="acp-shell-button acp-shell-switch" disabled={props.switchingWorkspace} onClick={() => props.onSwitchToApi()}>
          <IconCode size={16} /><span>{t("Bytt til Direkte API")}</span>
        </button>
        <button type="button" class="acp-shell-button acp-shell-start" disabled={props.switchingWorkspace}
          aria-label={t("Startskjerm")} title={t("Startskjerm")} onClick={() => props.onOpenStartScreen()}><IconMonitor size={17} /></button>
      </footer>
    </aside>
    <div class="settings-body acp-shell-body" ref={body} tabindex="-1" role="region" aria-label={active()?.label ?? t("Innstillinger")}>
      <div class="settings-content"><Suspense><Show when={active()} keyed>{(tab) => <Dynamic component={tab.render} />}</Show></Suspense></div>
    </div>
  </div>;
}
