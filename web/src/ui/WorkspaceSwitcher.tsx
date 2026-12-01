import { createSignal, Show, type JSX } from "solid-js";
import { t } from "../lib/i18n";
import { report } from "../state/app";
import { chooseWorkspace, isAcpWorkspace, openWorkspaceStart, switchingWorkspace } from "../state/workspace-kind";
import { ContextMenu, type MenuAnchor, type MenuEntry } from "./ContextMenu";
import { IconChevronDown, IconCode, IconMark, IconTerminal } from "./icons";

// The current workspace keeps its icon and gets a check at the end, so the choice shows without a tooltip.
export function workspaceMenuEntries(opener?: HTMLButtonElement): MenuEntry[] {
  return [
    { label: t("Direkte API"), icon: IconCode, chosen: !isAcpWorkspace(), disabled: switchingWorkspace(), run: () => void chooseWorkspace("api").catch(report) },
    { label: t("ACP & Pi"), icon: IconTerminal, chosen: isAcpWorkspace(), disabled: switchingWorkspace(), run: () => void chooseWorkspace("acp").catch(report) },
    { label: t("Startskjerm"), icon: IconMark, run: () => openWorkspaceStart(opener) },
  ];
}

// rail: only the workspace's icon, in the thin row of icons. status: the connection dot, which the
// profile button carries in Direct API and this button carries in ACP & Pi, where there is none.
export function WorkspaceSwitcher(props: { rail?: boolean; status?: JSX.Element }) {
  const [anchor, setAnchor] = createSignal<MenuAnchor | null>(null);
  let button!: HTMLButtonElement;
  const name = () => isAcpWorkspace() ? t("ACP & Pi") : t("Direkte API");
  const label = () => `${t("Bytt arbeidsflate")}: ${name()}`;
  return (
    <>
      <button type="button" ref={button} class={props.rail ? "icon-button rail-button workspace-switcher-rail" : "btn btn-small workspace-switcher"} data-testid="workspace-switcher"
        title={label()} aria-label={label()} aria-haspopup="menu" aria-expanded={!!anchor()}
        onClick={() => setAnchor(anchor() ? null : { x: 0, y: 0, rect: button.getBoundingClientRect(), alignLeft: true })}>
        {props.status}
        <Show when={props.rail} fallback={<><span>{name()}</span><IconChevronDown size={11} /></>}>
          {isAcpWorkspace() ? <IconTerminal size={16} /> : <IconCode size={16} />}
        </Show>
      </button>
      <Show when={anchor()}>{(current) =>
        <ContextMenu anchor={current()} label={t("Bytt arbeidsflate")} entries={workspaceMenuEntries(button)} onClose={() => setAnchor(null)} />
      }</Show>
    </>
  );
}
