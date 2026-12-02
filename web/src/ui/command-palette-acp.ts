import type { Project, Thread } from "../../../shared/protocol";
import { post } from "../lib/api";
import { language, t } from "../lib/i18n";
import { acpSession } from "../state/acp-session";
import { closeAcpView, openAcpSetup, openAcpUsage } from "../state/acp-views";
import { dispatchComposerCommand } from "../state/actions";
import { toast } from "../state/app";
import { createThreadFor, openThread } from "../state/navigate";
import { driverFor, isAcpWorkspace, preferredExternal, threadWorkspaceKind } from "../state/workspace-kind";
import type { ActionDef } from "./CommandPalette";
import { confirmDialog } from "./dialogs";
import { IconCompose, IconGauge, IconInfo, IconReset, IconSettings, IconSliders, IconSpark } from "./icons";

interface AcpPaletteContext {
  thread: Thread | undefined;
  project: Project | undefined;
}

function showSessionInfo(thread: Thread, agent: string): void {
  const session = acpSession(thread.id);
  const sessionId = session?.sessionId ?? thread.externalSessionId;
  const shortId = sessionId && sessionId.length > 8 ? `${sessionId.slice(0, 8)}…` : sessionId;
  const modeId = session?.currentModeId;
  const mode = session?.modes.find((mode) => mode.id === modeId)?.name ?? modeId;
  const startedAt = session?.startedAt;
  const fields = [
    t("Agent: {agent}", { agent }),
    t("Økt-ID: {id}", { id: shortId ?? t("Ingen økt") }),
    t("Startet: {time}", {
      time: startedAt == null ? t("Ukjent") : new Date(startedAt).toLocaleString(language(), { dateStyle: "short", timeStyle: "short" }),
    }),
    t("Agentmodus: {mode}", { mode: mode ?? t("Ukjent") }),
  ];
  if (session?.pid != null && session.phase !== "closed" && session.phase !== "crashed") {
    fields.push(t("PID: {pid}", { pid: session.pid }));
  }
  toast(fields.join(" · "), "info");
}

export function acpPaletteItems({ thread: focused, project }: AcpPaletteContext): ActionDef[] {
  if (!isAcpWorkspace()) return [];

  const thread = focused && threadWorkspaceKind(focused) === "acp" ? focused : undefined;
  const selection = thread ?? preferredExternal();
  const engineId = selection?.engineId;
  const agent = driverFor(engineId)?.name ?? engineId ?? t("Ukjent agent");
  const items: ActionDef[] = [
    { id: "acp.usage", workspace: true, icon: IconGauge, label: t("Bruk og grenser"), run: openAcpUsage },
    { id: "acp.setup", workspace: true, icon: IconSettings, label: t("Sett opp ACP-agenter"), run: () => openAcpSetup() },
    {
      id: "agent.model", workspace: true, icon: IconSliders, keys: "agent.model",
      label: t("Velg agent og modell"), run: () => dispatchComposerCommand("open-model"),
    },
    {
      id: "acp.plan", workspace: true, icon: IconSpark,
      label: t("Slå planmodus på/av"), words: t("agent plan planlegging modus"),
      run: () => dispatchComposerCommand("toggle-plan"),
    },
  ];

  if (engineId && project && (!thread || thread.projectId === project.id)) {
    items.push({
      id: "acp.thread.new", workspace: true, icon: IconCompose,
      label: t("Ny tråd med {agent} i {project}", { agent, project: project.name }), words: t("agent prosjekt ny tråd"),
      run: async () => {
        const created = await createThreadFor(project.id, selection?.modelId ?? null, { engineId });
        closeAcpView();
        await openThread(created);
      },
    });
  }

  if (!thread) return items;

  const url = `/api/threads/${encodeURIComponent(thread.id)}/acp-session`;
  items.push(
    {
      id: "acp.session.restart", workspace: true, icon: IconReset,
      label: t("Start agenten på nytt"), words: t("agent økt restart omstart"),
      run: async () => {
        await post(`${url}/restart`);
        toast(t("Agenten startes ved neste melding"), "info");
      },
    },
    {
      id: "acp.session.reset", workspace: true, icon: IconReset,
      label: t("Ny agentøkt…"), words: t("agent økt nullstill reset samtale"),
      run: async () => {
        const confirmed = await confirmDialog({
          title: t("Start ny agentøkt?"),
          text: t("Trådens meldinger beholdes og brukes som kontekst i den nye økten."),
          confirm: t("Start ny økt"),
        });
        if (confirmed) await post(`${url}/reset`, { confirm: true });
      },
    },
    {
      id: "acp.session.info", workspace: true, icon: IconInfo,
      label: t("Vis øktinfo"), words: t("agent økt info detaljer prosess modus"),
      run: () => showSessionInfo(thread, agent),
    },
  );

  for (const mode of thread.planMode ? [] : acpSession(thread.id)?.modes ?? []) {
    items.push({
      id: `acp.session.mode:${mode.id}`, workspace: true, icon: IconSliders,
      label: t("Bytt agentmodus: {mode}", { mode: mode.name }), words: t("agent økt modus"),
      run: () => post(`${url}/mode`, { modeId: mode.id }),
    });
  }
  return items;
}
