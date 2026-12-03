import { createEffect, createMemo, createSignal, createUniqueId, For, lazy, Match, on, onCleanup, onMount, Show, Suspense, Switch } from "solid-js";
import type { DriverListing } from "../../../shared/protocol";
import { lookupMessage, t } from "../lib/i18n";
import { send } from "../lib/socket";
import {
  acpSetupFocusDriver, autoDetectError, autoDetecting, closeAcpView, driverReadiness, lastAutoDetect,
  recommendedWizardStep, runAutoDetect, summarizeDriverReadiness,
} from "../state/acp-views";
import { app, report, setApp, setFolderPickerOpen, sortedProjects } from "../state/app";
import { newThreadIn } from "../state/navigate";
import { splitAcpDrivers } from "../state/provider-tiers";
import {
  activateDriver, driverEnabled, driverFor, drivers, installDriver, openSetupTerminal,
  preferredExternal, probeDriver, readyDrivers, selectExternal,
} from "../state/workspace-kind";
import { restorePageFocus } from "./acp-page-focus";
import { AgentIcon } from "./ModelMenu";
import { ProjectGlyph } from "./ProjectGlyph";
import { IconCheck, IconChevron, IconClose, IconCopy, IconPlus, IconSearch, IconTerminal } from "./icons";
import "../styles/acp-setup-wizard.css";
import "../styles/provider-disclosure.css";

const TerminalView = lazy(() => import("./TerminalDrawerView"));

type Step = 1 | 2 | 3;
type DriverAction = "activate" | "ready" | "auth" | "cli" | "install" | "terminal";
type SetupTerminal = { driverId: string; terminalId: string; projectId: string; action: "login" | "install" };
// What the server reports for a CLI it did not find (drivers/setup.ts).
const CLI_NOT_FOUND = "CLI-en ble ikke funnet.";

function Command(props: { value: string }) {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  // A long address breaks after a slash of its path instead of in the middle of a word, and never
  // right after «https://». The text itself is unchanged.
  const parts = () => props.value.split(/(?<=[^:/\s]\/)(?=[^/\s])/);

  async function copy() {
    try {
      await navigator.clipboard.writeText(props.value);
      setCopied(true);
      clearTimeout(timer);
      timer = setTimeout(() => setCopied(false), 1500);
    } catch {
      // The command remains selectable if the clipboard is unavailable.
    }
  }

  return (
    <div class="acp-wizard-command">
      <code dir="ltr"><For each={parts()}>{(part, index) => <>{index() > 0 && <wbr />}{part}</>}</For></code>
      <button type="button" class="icon-button" aria-label={t("Kopier kommandoen")} title={copied() ? t("Kopiert") : t("Kopier kommandoen")} onClick={() => void copy()}>
        <Show when={copied()} fallback={<IconCopy size={14} />}><IconCheck size={14} /></Show>
      </button>
    </div>
  );
}

function DriverCard(props: {
  driver: DriverListing;
  step: 1 | 2;
  focused: boolean;
  busy?: DriverAction;
  disabled: boolean;
  error?: string;
  onAction: (action: DriverAction, work: () => Promise<unknown>) => void;
  onSignIn: () => void;
  onTerminal: (action: "login" | "install") => void;
}) {
  let card!: HTMLElement;
  const id = () => props.driver.id;
  const availability = () => props.driver.availability;
  const setup = () => props.driver.setup ?? availability()?.setup;
  const readiness = () => driverReadiness(props.driver, driverEnabled(id()));
  const showCliSetup = () => props.step === 1 || readiness() === "missing";
  const binary = () => setup()?.cli.binaries.find((item) => item.installed);
  const version = () => binary()?.version ?? availability()?.version;
  const models = () => availability()?.authState === "ready" ? availability()?.models ?? [] : [];
  // «Ikke installert» already says that the CLI is missing. A failed install is still reported.
  const cliError = () => {
    const error = setup()?.cli.error;
    return readiness() === "missing" && error === CLI_NOT_FOUND ? undefined : error;
  };
  const statusLabel = () => {
    if (!availability()) return t("Status ukjent");
    switch (readiness()) {
      case "ready": return t("Klar");
      case "available": return t("Funnet · klar til aktivering");
      case "needs-auth": return t("Funnet · krever innlogging");
      case "missing": return t("Ikke installert");
      case "unverified": return t("Funnet · krever verifisering");
    }
  };

  createEffect(() => {
    if (!props.focused) return;
    const frame = requestAnimationFrame(() => {
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: "nearest" });
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  const probe = (stage: "auth" | "ready") => props.onAction(stage, () => probeDriver(id(), stage));
  const activate = () => props.onAction("activate", async () => {
    await activateDriver(id());
    if (!driverEnabled(id())) {
      setApp("settings", "enabledExternalDrivers", (ids) => [...(ids ?? []), id()]);
    }
  });
  const install = () => props.onAction("install", async () => {
    const result = await installDriver(id());
    if (!result.ok) throw new Error(result.error || t("Kunne ikke installere CLI-en."));
  });

  return (
    <article class="acp-wizard-card" ref={card} tabindex={-1} aria-label={props.driver.name} data-focused={props.focused ? "true" : undefined}>
      <header class="acp-wizard-card-head">
        <span class="acp-wizard-glyph"><AgentIcon driver={props.driver} size={22} /></span>
        <div class="acp-wizard-card-name">
          <h2>{props.driver.name}</h2>
          <div class="acp-wizard-chips">
            <Show when={version()}>{(value) => <span class="acp-wizard-chip">{value()}</span>}</Show>
            <Show when={binary()?.source}>{(source) =>
              <span class="acp-wizard-chip">{source() === "managed" ? t("Administrert") : "PATH"}</span>
            }</Show>
          </div>
        </div>
      </header>
      <div class="acp-wizard-card-status">
        <span class="acp-wizard-status" classList={{ muted: readiness() === "missing" }} data-state={readiness()} aria-live="polite">
          <Show when={readiness() === "ready"} fallback={<span class="acp-wizard-dot" aria-hidden="true" />}><IconCheck size={14} /></Show>
          {statusLabel()}
        </span>
      </div>
      <Show when={showCliSetup()}>
        <Show when={readiness() === "missing" && setup()?.cli.installCommand}>{(command) => <Command value={command()} />}</Show>
        <div class="acp-wizard-actions">
          <Switch>
            <Match when={readiness() === "ready"}>
              <button type="button" class="btn btn-small" disabled={props.disabled} onClick={() => probe("ready")}>
                {props.busy === "ready" ? t("Tester…") : t("Test på nytt")}
              </button>
            </Match>
            <Match when={readiness() === "available"}>
              <button type="button" class="btn btn-small" disabled={props.disabled} onClick={activate}>
                {props.busy === "activate" ? t("Tester…") : t("Aktiver")}
              </button>
            </Match>
            <Match when={readiness() === "needs-auth" || readiness() === "unverified"}>
              <button type="button" class="btn btn-small" onClick={props.onSignIn}>
                {readiness() === "needs-auth" ? t("Logg inn") : t("Sjekk innlogging")}
              </button>
            </Match>
            <Match when={setup()?.cli.canManagedInstall}>
              <button type="button" class="btn btn-small" disabled={props.disabled || setup()?.cli.installing} onClick={install}>
                {props.busy === "install" || setup()?.cli.installing ? t("Installerer…") : t("Installer")}
              </button>
            </Match>
            {/* A vendor's own installer script is only shown, to copy and run: the app never runs it. */}
            <Match when={setup()?.guided && setup()?.cli.canTerminalInstall && setup()?.cli.installCommand}>
              <button type="button" class="btn btn-small" disabled={props.disabled} onClick={() => props.onTerminal("install")}>
                <IconTerminal size={14} />{t("Åpne i terminal")}
              </button>
            </Match>
          </Switch>
        </div>
      </Show>
      <Show when={!showCliSetup()}>
        <Show when={setup()?.auth.loginCommand} fallback={<Show when={availability()?.authHint}>{(hint) => <p class="muted">{lookupMessage(hint())}</p>}</Show>}>
          {(command) => <Command value={command()} />}
        </Show>
        <Show when={models().length}>
          <ul class="acp-wizard-chips acp-wizard-models" aria-label={t("Tilgjengelige modeller")}>
            <For each={models().slice(0, 5)}>{(model) => <li class="acp-wizard-chip">{model.name}</li>}</For>
            <Show when={models().length > 5}><li class="acp-wizard-chip" title={t("{count} flere modeller", { count: models().length - 5 })}>+{models().length - 5}</li></Show>
          </ul>
        </Show>
        <div class="acp-wizard-actions">
          <Show when={setup()?.guided && setup()?.auth.loginCommand}>
            <button type="button" class="btn btn-small" disabled={props.disabled} onClick={() => props.onTerminal("login")}>
              <IconTerminal size={14} />{t("Logg inn i terminal")}
            </button>
          </Show>
          <button type="button" class="btn btn-small" disabled={props.disabled} onClick={() => probe("auth")}>
            {props.busy === "auth" ? t("Sjekker…") : t("Sjekk innlogging")}
          </button>
          <button type="button" class="btn btn-small" disabled={props.disabled || readiness() === "needs-auth"} onClick={activate}>
            {props.busy === "activate" ? t("Tester…") : t("Test og aktiver")}
          </button>
        </div>
      </Show>
      <Show when={props.error || cliError() || (!showCliSetup() && (setup()?.auth.error || setup()?.probe.error))}>
        {(message) => <p class="acp-wizard-error" role="alert">{lookupMessage(message())}</p>}
      </Show>
    </article>
  );
}

function WizardTerminal(props: { terminal: SetupTerminal; onClose: () => void }) {
  let dialog!: HTMLDialogElement;
  const login = () => props.terminal.action === "login";
  onMount(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      dialog.close();
    };
    // xterm consumes Escape before the browser can dismiss the dialog.
    dialog.addEventListener("keydown", handleEscape, true);
    onCleanup(() => dialog.removeEventListener("keydown", handleEscape, true));
    dialog.showModal();
  });

  return (
    <dialog ref={dialog} class="dialog acp-wizard-terminal" aria-labelledby="acp-wizard-terminal-title" onClose={props.onClose}>
      <header class="acp-wizard-toolbar">
        <h2 id="acp-wizard-terminal-title">{login() ? t("Logg inn i terminal") : t("Installer i terminal")}</h2>
        <button type="button" class="icon-button" aria-label={t("Lukk terminalen")} onClick={() => dialog.close()}><IconClose size={16} /></button>
      </header>
      <p class="muted">{t("Følg instruksjonene i terminalen. Lukk den når du er ferdig, så sjekkes oppsettet på nytt.")}</p>
      <div class="acp-wizard-terminal-host">
        <Suspense fallback={<p class="muted" role="status">{t("Starter terminalen…")}</p>}>
          <TerminalView projectId={props.terminal.projectId} terminalId={props.terminal.terminalId} resizing={false} onFocus={() => {}}
            register={(controls) => controls?.focus()} />
        </Suspense>
      </div>
      <div class="acp-wizard-footer">
        <button type="button" class="btn btn-primary" onClick={() => dialog.close()}>
          {login() ? t("Ferdig, sjekk innlogging") : t("Ferdig, sjekk installasjonen")}
        </button>
      </div>
    </dialog>
  );
}

export function AcpSetupWizard() {
  const enabled = () => app.settings.enabledExternalDrivers ?? [];
  const counts = createMemo(() => summarizeDriverReadiness(drivers(), enabled()));
  const installed = createMemo(() => drivers().filter((driver) => driverReadiness(driver, driverEnabled(driver.id)) !== "missing"));
  const [step, setStep] = createSignal<Step>(acpSetupFocusDriver() ? 2 : lastAutoDetect()
    ? recommendedWizardStep(drivers(), enabled(), sortedProjects().length) : 1);
  const [focusedDriver, setFocusedDriver] = createSignal(acpSetupFocusDriver());
  const [showMore, setShowMore] = createSignal(false);
  const moreId = createUniqueId();
  const [busy, setBusy] = createSignal<{ id: string; action: DriverAction }>();
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const [terminal, setTerminal] = createSignal<SetupTerminal>();
  const [startingThread, setStartingThread] = createSignal(false);
  const stepButtons: Partial<Record<Step, HTMLButtonElement>> = {};
  let opener: HTMLElement | null = null;
  let disposed = false;

  createEffect(on(acpSetupFocusDriver, (id) => setFocusedDriver(id)));
  createEffect(() => {
    const id = focusedDriver();
    if (!id) return;
    const driver = driverFor(id);
    setStep(driver && driverReadiness(driver, false) === "missing" ? 1 : 2);
  });
  onMount(() => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!focusedDriver()) stepButtons[step()]?.focus({ preventScroll: true });
    if (!lastAutoDetect() && !autoDetecting() && !autoDetectError()) void runAutoDetect();
  });
  onCleanup(() => {
    disposed = true;
    const open = terminal();
    if (open) send({ type: "terminal.close", terminalId: open.terminalId });
  });

  const blocked = () => !!busy() || autoDetecting() || !!terminal();
  const steps = [1, 2, 3] as const;
  const stepTitle = (value: Step) => {
    switch (value) {
      case 1: return t("1. Oppdag CLI-er");
      case 2: return t("2. Logg inn og aktiver");
      case 3: return t("3. Prosjekter og start");
    }
  };
  const stepCount = (value: Step) => {
    switch (value) {
      case 1: return counts().installed;
      case 2: return readyDrivers().length;
      case 3: return sortedProjects().length;
    }
  };
  // Both steps list what was found first, in catalog order.
  const cardDrivers = createMemo(() => {
    const found = installed();
    return [...found, ...drivers().filter((driver) => !found.includes(driver))];
  });
  const cardTiers = createMemo(() => {
    const promoted = new Set(enabled());
    const focus = focusedDriver();
    if (focus) promoted.add(focus);
    return splitAcpDrivers(cardDrivers(), promoted);
  });
  const cardIds = createMemo(() => ({
    primary: cardTiers().primary.map((driver) => driver.id),
    extra: cardTiers().extra.map((driver) => driver.id),
  }));
  createEffect(on(() => {
    const focus = acpSetupFocusDriver();
    if (!focus) return;
    const { extra } = splitAcpDrivers(cardDrivers(), new Set(enabled()));
    return extra.some((driver) => driver.id === focus) ? focus : undefined;
  }, (extraFocus) => {
    if (extraFocus) setShowMore(true);
  }));
  const renderDriver = (id: string) => (
    <Show when={driverFor(id)}>{(driver) =>
      <DriverCard driver={driver()} step={step() === 2 ? 2 : 1} focused={focusedDriver() === id}
        busy={busy()?.id === id ? busy()?.action : undefined} disabled={blocked()} error={errors()[id]}
        onAction={(action, work) => void run(id, action, work)}
        onSignIn={() => setFocusedDriver(id)}
        onTerminal={(action) => void showTerminal(id, action)} />
    }</Show>
  );
  const goTo = (value: Step) => {
    setFocusedDriver(undefined);
    setStep(value);
    stepButtons[value]?.focus();
  };

  const leaveWizard = () => {
    closeAcpView();
    restorePageFocus(opener);
  };

  function navigateSteps(event: KeyboardEvent, value: Step) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = steps.indexOf(value);
    let next: Step;
    switch (event.key) {
      case "Home": next = steps[0]; break;
      case "End": next = steps[steps.length - 1]; break;
      case "ArrowRight": case "ArrowDown": next = steps[(index + 1) % steps.length]; break;
      case "ArrowLeft": case "ArrowUp": next = steps[(index + steps.length - 1) % steps.length]; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    goTo(next);
  }

  async function run(id: string, action: DriverAction, work: () => Promise<unknown>, afterTerminal = false) {
    if (busy() || terminal() || (!afterTerminal && autoDetecting())) return;
    setBusy({ id, action });
    setErrors((current) => ({ ...current, [id]: "" }));
    try {
      await work();
    } catch (error) {
      setErrors((current) => ({ ...current, [id]: (error as Error).message || t("Noe gikk galt") }));
    } finally {
      setBusy(undefined);
    }
  }

  const showTerminal = (driverId: string, action: "login" | "install") => run(driverId, "terminal", async () => {
    const opened = await openSetupTerminal(driverId, action);
    if (disposed) send({ type: "terminal.close", terminalId: opened.terminalId });
    else setTerminal({ ...opened, driverId, action });
  });
  const closeTerminal = () => {
    const open = terminal();
    if (!open) return;
    send({ type: "terminal.close", terminalId: open.terminalId });
    setTerminal(undefined);
    const stage = open.action === "login" ? "auth" : "cli";
    void run(open.driverId, stage, () => probeDriver(open.driverId, stage), true);
  };
  async function startThread(projectId: string) {
    if (startingThread()) return;
    setStartingThread(true);
    try {
      await newThreadIn(projectId);
      if (!disposed) closeAcpView();
    } catch (error) {
      report(error);
    } finally {
      setStartingThread(false);
    }
  }

  return (
    <section class="acp-wizard" aria-labelledby="acp-wizard-title" data-testid="acp-setup-wizard"
      on:keydown={(event) => {
        if (event.key !== "Escape" || terminal() || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        leaveWizard();
      }}>
      <div class="acp-wizard-inner">
        <header class="acp-wizard-toolbar acp-wizard-header">
          <div>
            <h1 id="acp-wizard-title">{t("Sett opp ACP-agenter")}</h1>
            <p class="muted">{t("Agentic Desktop finner installerte CLI-er automatisk. Logg inn og aktiver agentene du vil bruke.")}</p>
          </div>
          <div class="acp-wizard-actions">
            <button type="button" class="btn" disabled={blocked()} onClick={() => void runAutoDetect(false)}><IconSearch size={14} />{t("Søk på nytt")}</button>
            <button type="button" class="btn" onClick={leaveWizard}><IconClose size={14} />{t("Tilbake til tråder")}</button>
          </div>
        </header>
        <nav aria-label={t("Oppsettstrinn")}>
          <ol class="acp-wizard-steps">
            <For each={steps}>{(value) =>
              <li>
                <button type="button" class="acp-wizard-step" id={`acp-wizard-step-${value}`} ref={(button) => { stepButtons[value] = button; }}
                  aria-current={step() === value ? "step" : undefined} aria-controls="acp-wizard-content" on:keydown={(event) => navigateSteps(event, value)} onClick={() => goTo(value)}>
                  <span>{stepTitle(value)}</span><span class="acp-wizard-chip">{stepCount(value)}</span>
                </button>
              </li>
            }</For>
          </ol>
        </nav>
        <Show when={autoDetecting()}>
          <div role="status"><span class="acp-wizard-chip">{t("Sjekker installerte CLI-er…")}</span></div>
        </Show>
        <Show when={autoDetectError()}>{(error) => <p class="acp-wizard-error" role="alert">{error()}</p>}</Show>
        <section id="acp-wizard-content" aria-labelledby={`acp-wizard-step-${step()}`} class="acp-wizard-content">
          <Show when={step() === 1 && counts().readyNotEnabled > 0}>
            <div class="acp-wizard-toolbar acp-wizard-banner">
              <p role="status">{counts().readyNotEnabled === 1 ? t("Fant én klar agent på maskinen") : t("Fant {count} klare agenter på maskinen", { count: counts().readyNotEnabled })}</p>
              <button type="button" class="btn btn-primary" disabled={blocked()} onClick={() => void runAutoDetect(true)}>{t("Aktiver alle klare")}</button>
            </div>
          </Show>
          <Show when={step() === 2 && !installed().length && !autoDetecting()}>
            <div class="acp-wizard-empty">
              <p>{t("Ingen CLI-er er installert ennå. Gå tilbake for å finne eller installere en CLI.")}</p>
              <button type="button" class="btn" onClick={() => goTo(1)}>{t("Oppdag CLI-er")}</button>
            </div>
          </Show>
          <Show when={step() === 1 || step() === 2}>
            <div class="acp-wizard-grid">
              <For each={cardIds().primary}>{renderDriver}</For>
              <Show when={cardIds().extra.length}>
                <button type="button" class="provider-disclosure acp-wizard-more" data-testid="acp-wizard-more-agents"
                  aria-expanded={showMore()} aria-controls={moreId} onClick={() => setShowMore((open) => !open)}>
                  <IconChevron size={14} />{t("Flere agenter ({count})", { count: cardIds().extra.length })}
                </button>
                <div id={moreId} class="provider-disclosure-content" hidden={!showMore()}>
                  <Show when={showMore()}><For each={cardIds().extra}>{renderDriver}</For></Show>
                </div>
              </Show>
            </div>
          </Show>
          <Show when={step() === 3}>
            <section class="acp-wizard-projects" aria-labelledby="acp-wizard-projects-title">
              <header class="acp-wizard-toolbar">
                <h2 id="acp-wizard-projects-title">{t("Prosjekter")}</h2>
                <button type="button" class="btn btn-primary" onClick={() => setFolderPickerOpen(true)}>
                  <IconPlus size={16} />{t("Legg til prosjektmappe…")}
                </button>
              </header>
              <Show when={sortedProjects().length} fallback={<p class="acp-wizard-empty">{t("Legg til en prosjektmappe for å starte en agenttråd.")}</p>}>
                <ul class="acp-wizard-project-list">
                  <For each={sortedProjects()}>{(project) =>
                    <li class="acp-wizard-toolbar acp-wizard-project">
                      <div class="acp-wizard-project-info">
                        <span class="acp-wizard-glyph"><ProjectGlyph project={project} size={20} /></span>
                        <div>
                          <strong>{project.name}</strong>
                          <span class="muted" dir="ltr">{project.path}</span>
                          <Show when={project.folderMissing}><span class="muted">{t("Mappen mangler")}</span></Show>
                        </div>
                      </div>
                      <button type="button" class="btn btn-small" aria-label={t("Start tråd i {name}", { name: project.name })}
                        disabled={project.folderMissing || startingThread()} onClick={() => void startThread(project.id)}>
                        {t("Start tråd")}<IconChevron size={14} />
                      </button>
                    </li>
                  }</For>
                </ul>
              </Show>
            </section>
            <section class="acp-wizard-default" aria-labelledby="acp-wizard-default-title">
              <h2 id="acp-wizard-default-title">{t("Standardagent")}</h2>
              <Show when={readyDrivers().length} fallback={<p class="muted">{t("Aktiver en agent for å velge den som standard.")}</p>}>
                <div class="acp-wizard-actions">
                  <For each={readyDrivers()}>{(driver) =>
                    <button type="button" class="acp-wizard-choice" aria-pressed={preferredExternal()?.engineId === driver.id}
                      onClick={() => selectExternal({ engineId: driver.id, modelId: null })}>
                      <AgentIcon driver={driver} size={18} />{driver.name}
                      <Show when={preferredExternal()?.engineId === driver.id}><IconCheck size={14} /></Show>
                    </button>
                  }</For>
                </div>
              </Show>
            </section>
          </Show>
        </section>
        <footer class="acp-wizard-footer">
          <Show when={step() !== 1}><button type="button" class="btn" onClick={() => goTo(step() === 3 ? 2 : 1)}>{t("Tilbake")}</button></Show>
          <Switch>
            <Match when={step() === 1}><button type="button" class="btn btn-primary" onClick={() => goTo(2)}>{t("Neste: Logg inn og aktiver")}<IconChevron size={14} /></button></Match>
            <Match when={step() === 2}><button type="button" class="btn btn-primary" onClick={() => goTo(3)}>{t("Neste: Prosjekter og start")}<IconChevron size={14} /></button></Match>
            <Match when={step() === 3}><button type="button" class="btn btn-primary" onClick={leaveWizard}>{t("Ferdig – gå til arbeidsflaten")}</button></Match>
          </Switch>
        </footer>
      </div>
      <Show when={terminal()} keyed>{(open) => <WizardTerminal terminal={open} onClose={closeTerminal} />}</Show>
    </section>
  );
}

export default AcpSetupWizard;
