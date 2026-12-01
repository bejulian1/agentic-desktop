import { createSignal, Show } from "solid-js";
import { t } from "../lib/i18n";
import { report } from "../state/app";
import { chooseWorkspace, isAcpWorkspace, openWorkspaceStart, switchingWorkspace } from "../state/workspace-kind";
import { ContextMenu, type MenuAnchor, type MenuEntry } from "./ContextMenu";
import { IconChevronDown, IconCode, IconMark, IconTerminal } from "./icons";

export function workspaceMenuEntries(opener?: HTMLButtonElement): MenuEntry[] {
  return [
    { label: t("Direkte API"), icon: IconCode, checked: !isAcpWorkspace(), disabled: switchingWorkspace(), run: () => void chooseWorkspace("api").catch(report) },
    { label: t("ACP & Pi"), icon: IconTerminal, checked: isAcpWorkspace(), disabled: switchingWorkspace(), run: () => void chooseWorkspace("acp").catch(report) },
    { label: t("Startskjerm"), icon: IconMark, run: () => openWorkspaceStart(opener) },
  ];
}

export function WorkspaceSwitcher() {
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  let button!: HTMLButtonElement;
  return (
    <>
      <button type="button" ref={button} class="btn btn-small workspace-switcher" data-testid="workspace-switcher"
        title={t("Bytt arbeidsflate")} aria-label={t("Bytt arbeidsflate")} aria-haspopup="menu" aria-expanded={!!anchor()}
        onClick={() => setAnchor(anchor() ? null : { x: 0, y: 0, rect: button.getBoundingClientRect() })}>
        <span>{isAcpWorkspace() ? t("ACP & Pi") : t("Direkte API")}</span><IconChevronDown size={11} />
      </button>
      <Show when={anchor()}>{(current) =>
        <ContextMenu anchor={current()} label={t("Bytt arbeidsflate")} entries={workspaceMenuEntries(button)} onClose={() => setAnchor(null)} />
      }</Show>
    </>
  );
}
