// Innstillinger → Agenter & motorer: one agent's setup in three steps. 1. Installer CLI, 2. Logg inn /
// autentiser, 3. Test og aktiver. Each step says whether it has passed, and its actions run on the
// server (drivers/setup.ts). Logins open in a terminal inside this page, so OAuth and device logins
// never take the user out of Innstillinger.
import { createEffect, createMemo, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense, type JSX } from "solid-js";
import type { DriverListing, DriverSetupAuthState, DriverSetupStatus, DriverSetupStep } from "../../../../shared/protocol";
import { ApiError } from "../../lib/api";
import { relativeTime } from "../../lib/format";
import { lookupMessage, plural, t } from "../../lib/i18n";
import { send } from "../../lib/socket";
import { activateDriver, authHintText, installDriver, openSetupTerminal, probeDriver, setupStep } from "../../state/workspace-kind";
import { IconCheck, IconClose, IconCopy, IconWarn } from "../icons";
import "../../styles/terminal-drawer.css";

const TerminalView = lazy(() => import("../TerminalDrawerView"));

type Busy = "cli" | "auth" | "ready" | "install" | "terminal";
type StepState = "pass" | "current" | "pending" | "warn";

export const stepTitles = (): Record<DriverSetupStep, string> => ({
  1: t("Installer CLI"),
  2: t("Logg inn / autentiser"),
  3: t("Test og aktiver"),
});

export function authLabel(state: DriverSetupAuthState): string {
  switch (state) {
    case "authenticated": return t("Innlogget");
    case "configured": return t("Konfigurert");
    case "needs-auth": return t("Krever innlogging");
    case "not-required": return t("Ikke nødvendig");
    default: return t("Ukjent");
  }
}

function statusOf(driver: DriverListing): DriverSetupStatus | undefined {
  return driver.setup ?? driver.availability?.setup;
}

function stepState(setup: DriverSetupStatus | undefined, step: DriverSetupStep, next: DriverSetupStep | null): StepState {
  if (next === null || step < next) return step === 2 && setup?.auth.state === "unknown" ? "warn" : "pass";
  return step === next ? "current" : "pending";
}

function CopyCommand(props: { command: string }) {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.command);
      setCopied(true);
      clearTimeout(timer);
      timer = setTimeout(() => setCopied(false), 1500);
    } catch {
      // The command stays selectable when the clipboard is unavailable.
    }
  };
  return (
    <div class="setup-command">
      <code dir="ltr">{props.command}</code>
      <button type="button" class="icon-button" aria-label={t("Kopier kommandoen")} title={copied() ? t("Kopiert") : t("Kopier kommandoen")} onClick={() => void copy()}>
        <Show when={copied()} fallback={<IconCopy size={14} />}><IconCheck size={14} /></Show>
      </button>
    </div>
  );
}

// The login or install command in a real terminal, in a modal over Innstillinger.
function SetupTerminal(props: { title: string; projectId: string; terminalId: string; done: string; onClose: () => void }) {
  let dialog!: HTMLDialogElement;
  onMount(() => dialog.showModal());
  const close = () => {
    send({ type: "terminal.close", terminalId: props.terminalId });
    props.onClose();
  };
  return (
    <dialog ref={dialog} class="dialog setup-terminal-dialog" aria-labelledby="setup-terminal-title" data-testid="setup-terminal"
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <div class="setup-terminal-head">
        <h2 id="setup-terminal-title"><code dir="ltr">{props.title}</code></h2>
        <button type="button" class="icon-button" aria-label={t("Lukk terminalen")} onClick={close}><IconClose size={14} /></button>
      </div>
      <p class="muted">{t("Følg instruksjonene i terminalen. Lukk den når du er ferdig, så sjekkes oppsettet på nytt.")}</p>
      <div class="setup-terminal-host">
        <Suspense fallback={<p class="muted" role="status">{t("Starter terminalen…")}</p>}>
          <TerminalView projectId={props.projectId} terminalId={props.terminalId} resizing={false} onFocus={() => {}}
            register={(controls) => controls?.focus()} />
        </Suspense>
      </div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-primary" onClick={close}>{props.done}</button>
      </div>
    </dialog>
  );
}

export function ProviderSetupStepper(props: { driver: DriverListing; focus?: { step: DriverSetupStep | null; at: number } }) {
  const id = () => props.driver.id;
  const setup = () => statusOf(props.driver);
  const next = () => setupStep(props.driver);
  const [busy, setBusy] = createSignal<Busy | null>(null);
  const [error, setError] = createSignal("");
  const [logs, setLogs] = createSignal<string[]>([]);
  const [open, setOpen] = createSignal<DriverSetupStep>(next() ?? 3);
  const [terminal, setTerminal] = createSignal<{ terminalId: string; projectId: string; action: "login" | "install"; title: string }>();
  // Follow the agent to its next step, and to the step a link asked for.
  createEffect(on(next, (step) => setOpen(step ?? 3), { defer: true }));
  createEffect(on(() => props.focus, (focus) => { if (focus) setOpen(focus.step ?? next() ?? 3); }));

  const run = async (what: Busy, work: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(what);
    setError("");
    try {
      await work();
    } catch (err) {
      setError((err as Error).message);
      const step = (err as ApiError).body?.nextStep;
      if (step === 1 || step === 2 || step === 3) setOpen(step);
    } finally {
      setBusy(null);
    }
  };
  const probe = (stage: "cli" | "auth" | "ready") => run(stage, () => probeDriver(id(), stage));
  const install = () => run("install", async () => {
    setLogs([]);
    const result = await installDriver(id());
    setLogs(result.logs);
    if (result.error) throw new Error(lookupMessage(result.error));
  });
  const openTerminal = (action: "login" | "install") => run("terminal", async () => {
    const opened = await openSetupTerminal(id(), action);
    const title = action === "login" ? setup()?.auth.loginCommand ?? "" : setup()?.cli.installCommand ?? "";
    setTerminal({ ...opened, action, title });
  });
  const closeTerminal = () => {
    const action = terminal()?.action;
    setTerminal(undefined);
    void probe(action === "install" ? "cli" : "auth");
  };
  // A guided agent checks its CLI and login when the steps open; that runs no conversation.
  onMount(() => { if (setup()?.guided) void probe("auth"); });

  const step = (n: DriverSetupStep, summary: () => string, body: () => JSX.Element) => {
    const state = () => stepState(setup(), n, next());
    const panel = `setup-${id().replace(/[^\w-]/g, "-")}-${n}`;
    return (
      <li class="setup-step" data-state={state()} data-step={n}>
        <button type="button" class="setup-step-head" aria-expanded={open() === n} aria-controls={panel} onClick={() => setOpen(n)}>
          <span class="setup-step-mark" aria-hidden="true">
            <Show when={state() === "pass"} fallback={<Show when={state() === "warn"} fallback={n}><IconWarn size={12} /></Show>}><IconCheck size={12} /></Show>
          </span>
          <span class="setup-step-title">{t("{step}. {title}", { step: n, title: stepTitles()[n] })}</span>
          <span class="setup-step-summary muted">{summary()}</span>
        </button>
        <Show when={open() === n}>
          <div class="setup-step-body" id={panel} role="region" aria-label={stepTitles()[n]}>{body()}</div>
        </Show>
      </li>
    );
  };

  const cliSummary = () => {
    const status = setup();
    if (status?.cli.installing || busy() === "install") return t("Installerer…");
    if (!status?.cli.ok) return t("Ikke installert");
    const versions = status.cli.binaries.filter(({ version }) => version).map(({ name, version }) => `${name} ${version}`);
    return versions.length ? versions.join(" · ") : t("Installert");
  };
  const authSummary = () => {
    const auth = setup()?.auth;
    if (!auth) return "";
    return auth.detail ? t("{state} ({detail})", { state: authLabel(auth.state), detail: lookupMessage(auth.detail) }) : authLabel(auth.state);
  };
  const probeSummary = () => {
    const status = setup();
    if (next() === null) return t("Klar");
    if (status?.probe.error) return t("Testen feilet");
    return t("Ikke testet");
  };
  const models = createMemo(() => props.driver.availability?.models ?? []);

  return (
    <div class="provider-setup" data-testid="provider-setup" data-driver={id()} role="group" aria-label={t("Oppsett av {name}", { name: props.driver.name })}>
      <ol class="setup-steps">
        {step(1, cliSummary, () => <>
          <Show when={setup()?.cli.binaries.length}>
            <ul class="setup-binaries">
              <For each={setup()!.cli.binaries}>{(binary) =>
                <li data-installed={binary.installed}>
                  <code dir="ltr">{binary.name}</code>
                  <span class="muted">
                    {binary.installed
                      ? [binary.version ? t("versjon {version}", { version: binary.version }) : t("Installert"),
                        binary.source === "managed" ? t("installert av Agentic Desktop") : binary.source === "path" ? t("fra PATH") : ""].filter(Boolean).join(" · ")
                      : t("Ikke funnet")}
                  </span>
                </li>
              }</For>
            </ul>
          </Show>
          <Show when={setup()?.guided && setup()?.cli.installCommand}>{(command) => <CopyCommand command={command()} />}</Show>
          <Show when={setup()?.cli.error}>{(message) => <p class="form-error" role="alert">{lookupMessage(message())}</p>}</Show>
          <div class="row-actions">
            <Show when={setup()?.guided && setup()?.cli.canManagedInstall}>
              <button type="button" class="btn btn-small btn-primary" disabled={!!busy() || setup()?.cli.installing} onClick={() => void install()}>
                {busy() === "install" ? t("Installerer…") : t("Installer i Agentic Desktop")}
              </button>
            </Show>
            <Show when={setup()?.guided}>
              <button type="button" class="btn btn-small" disabled={!!busy()} onClick={() => void openTerminal("install")}>{t("Åpne i terminal")}</button>
            </Show>
            <button type="button" class="btn btn-small" disabled={!!busy()} onClick={() => void probe("cli")}>
              {busy() === "cli" ? t("Sjekker…") : t("Sjekk på nytt")}
            </button>
          </div>
          <Show when={logs().length}><pre class="setup-log" aria-label={t("Installasjonslogg")}>{logs().join("\n")}</pre></Show>
        </>)}
        {step(2, authSummary, () => <>
          <p class="setup-auth">
            <span class="pill" data-state={setup()?.auth.state === "needs-auth" ? "needs-auth" : setup()?.auth.state === "unknown" ? undefined : "ready"}>
              {authLabel(setup()?.auth.state ?? "unknown")}
            </span>
            <Show when={setup()?.auth.checkedAt}>{(at) => <span class="muted">{t("Sjekket {time}", { time: relativeTime(at()) })}</span>}</Show>
          </p>
          <Show when={setup()?.auth.error}>{(message) => <p class="muted">{lookupMessage(message())}</p>}</Show>
          <Show when={setup()?.guided} fallback={<Show when={props.driver.availability?.authHint}>{(hint) => <p class="muted">{authHintText(hint())}</p>}</Show>}>
            <CopyCommand command={setup()!.auth.loginCommand} />
          </Show>
          <div class="row-actions">
            <Show when={setup()?.guided}>
              <button type="button" class="btn btn-small btn-primary" disabled={!!busy() || !setup()?.cli.ok} onClick={() => void openTerminal("login")}>{t("Logg inn i terminal")}</button>
            </Show>
            <button type="button" class="btn btn-small" disabled={!!busy() || !setup()?.cli.ok} onClick={() => void probe("auth")}>
              {busy() === "auth" ? t("Sjekker…") : t("Sjekk innlogging")}
            </button>
          </div>
        </>)}
        {step(3, probeSummary, () => <>
          <Show when={setup()?.probe.checkedAt} fallback={<p class="muted">{t("Testen starter agenten uten en samtale og leser modellene den tilbyr.")}</p>}>
            {(at) => <p class="muted">
              {[t("Testet {time}", { time: relativeTime(at()) }),
                setup()!.probe.ok ? plural(setup()!.probe.modelCount, "{count} modell", "{count} modeller") : "",
                setup()!.probe.version ? t("versjon {version}", { version: setup()!.probe.version! }) : ""].filter(Boolean).join(" · ")}
            </p>}
          </Show>
          <Show when={setup()?.probe.error}>{(message) => <p class="form-error" role="alert">{lookupMessage(message())}</p>}</Show>
          <Show when={next() === null && setup()?.probe.ok}>
            <p class="setup-ready" role="status"><IconCheck size={14} />
              {models().length ? t("Klar med {models}", { models: models().slice(0, 4).map(({ name }) => name).join(", ") }) : t("Klar med agentens standardmodell")}
            </p>
          </Show>
          <div class="row-actions">
            <button type="button" class="btn btn-small btn-primary" disabled={!!busy() || (next() !== null && next()! < 3)}
              onClick={() => void run("ready", () => activateDriver(id()))}>
              {busy() === "ready" ? t("Tester…") : next() === null ? t("Test på nytt") : t("Test og aktiver")}
            </button>
          </div>
        </>)}
      </ol>
      <Show when={error()}><p class="form-error" role="alert">{error()}</p></Show>
      <Show when={terminal()}>{(open) =>
        <SetupTerminal title={open().title} projectId={open().projectId} terminalId={open().terminalId} onClose={closeTerminal}
          done={open().action === "login" ? t("Ferdig, sjekk innlogging") : t("Ferdig, sjekk installasjonen")} />
      }</Show>
    </div>
  );
}
