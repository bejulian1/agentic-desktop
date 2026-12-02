import type { AcpSessionState, DriverFailure, DriverFailureKind } from "../../../shared/acp-session.ts";
import { sourceText as t } from "../../../shared/i18n.ts";

export const resumedStatusDuration = 3000;

export interface SessionStatusView {
  text: string;
  tone: "neutral" | "warn" | "error";
  spinner: boolean;
  values?: { agent: string };
}

export function statusLine(state: AcpSessionState | undefined, driverName: string, now: number): SessionStatusView | null {
  switch (state?.phase) {
    case "starting":
      return { text: t("Starter {agent}…"), tone: "neutral", spinner: true, values: { agent: driverName } };
    case "loading":
      return { text: t("Gjenopptar økten…"), tone: "neutral", spinner: true };
    case "cancelling":
      return { text: t("Avbryter…"), tone: "neutral", spinner: true };
    case "crashed":
      return { text: t("Agenten stoppet uventet"), tone: "error", spinner: false };
    case "idle":
      if (state.resumed && now - state.updatedAt <= resumedStatusDuration) {
        return { text: t("Fortsatte forrige økt"), tone: "neutral", spinner: false };
      }
  }
  return null;
}

export type BannerAction = "login" | "setup" | "restart" | "retry" | "new-session" | "details" | "dismiss";

export interface FailureBannerView {
  title: string;
  body: string;
  hint?: string;
  actions: BannerAction[];
  values?: { agent: string };
}

const failureViews: Record<DriverFailureKind, FailureBannerView> = {
  auth: {
    title: t("Agenten krever innlogging"),
    body: t("Logg inn i {agent} for å fortsette."),
    actions: ["login"],
  },
  "not-installed": {
    title: t("Agenten er ikke installert"),
    body: t("Fullfør oppsettet av {agent} før du prøver igjen."),
    actions: ["setup"],
  },
  crashed: {
    title: t("Agenten stoppet uventet"),
    body: t("{agent} stoppet før svaret var ferdig."),
    actions: ["restart", "retry"],
  },
  protocol: {
    title: t("Kommunikasjonen med agenten sviktet"),
    body: t("Appen fikk et svar fra {agent} som den ikke kunne behandle."),
    actions: ["restart", "new-session"],
  },
  timeout: {
    title: t("Agenten svarte ikke i tide"),
    body: t("Tidsfristen gikk ut mens appen ventet på {agent}."),
    actions: ["retry", "restart"],
  },
  refused: {
    title: t("Agenten avviste forespørselen"),
    body: t("{agent} ville ikke behandle meldingen. Du kan endre meldingen og sende den på nytt."),
    actions: ["new-session"],
  },
  "max-tokens": {
    title: t("Agenten nådde tokengrensen"),
    body: t("{agent} nådde grensen for hvor mange tokens den kunne bruke."),
    actions: ["new-session"],
  },
  "agent-cancelled": {
    title: t("Agenten avbrøt svaret"),
    body: t("{agent} avsluttet forespørselen før svaret var ferdig."),
    actions: ["retry"],
  },
  busy: {
    title: t("Agenten er opptatt"),
    body: t("Vent til {agent} er ledig før du prøver igjen."),
    actions: ["retry"],
  },
  "usage-limit": {
    title: t("Bruksgrensen er nådd"),
    body: t("{agent} kan ikke behandle flere forespørsler akkurat nå."),
    hint: t("Prøv igjen senere, eller bytt agent i en ny tråd"),
    actions: ["retry"],
  },
  unknown: {
    title: t("Det oppstod en feil i agenten"),
    body: t("{agent} kunne ikke fullføre forespørselen."),
    actions: ["retry", "restart"],
  },
};

export function bannerFor(failure: DriverFailure, driverName: string): FailureBannerView {
  const view = failureViews[failure.kind];
  const actions = [...view.actions];
  if (failure.detail) actions.push("details");
  actions.push("dismiss");
  return { ...view, actions, values: { agent: driverName } };
}

export function dismissalKey(threadId: string, failure: DriverFailure): string {
  return `${threadId}:${failure.kind}:${failure.message}`;
}

export function contextMetrics(context: { used: number; size: number } | null | undefined): { used: number; size: number; percent: number; warn: boolean } | null {
  if (!context || !Number.isFinite(context.size) || context.size <= 0 || !Number.isFinite(context.used)) return null;
  const percent = Math.max(0, Math.min(100, (context.used / context.size) * 100));
  return { used: context.used, size: context.size, percent, warn: percent >= 80 };
}
