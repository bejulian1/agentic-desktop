import { t } from "../lib/i18n";
// Settings from Innstillinger that act on the whole app (round 5, agent C). The look is data
// attributes and CSS variables on <html>, read by styles/settings.css. public/theme.js applies a
// copy from localStorage before the first paint, so a stored accent or text size never flashes.
// The rest are small behaviours: the mode the app opens in, a sound or a system notification when
// a turn ends, fails or needs input/approval, and asking before the tab closes while a thread runs.
import { setMathRendering } from "../markdown/options";
import { threadNotificationsOf, type Settings, type Thread } from "../../../shared/protocol";
import { playChime, prepareSound } from "../lib/sound";
import { on } from "../lib/socket";
import { app, mode, scope, setMode, setSettingsOpen, settingsOpen, toast } from "./app";
import { gridFor } from "./grid";
import { openThread } from "./navigate";

const LOOK_KEY = "ad-look";
let current: Partial<Settings> = {};

interface Look {
  attrs: Record<string, string>;
  vars: Record<string, string>;
}

function lookOf(settings: Partial<Settings>): Look {
  const attrs: Record<string, string> = {};
  const vars: Record<string, string> = {};
  if (settings.accent && settings.accent !== "blue") attrs["data-accent"] = settings.accent;
  // Round 8: a colour theme from styles/extra.css. Light or dark is still data-theme (lib/theme.ts).
  if (settings.themePreset && settings.themePreset !== "standard") attrs["data-palette"] = settings.themePreset;
  if (settings.density && settings.density !== "normal") attrs["data-density"] = settings.density;
  if (settings.uiFontSize && settings.uiFontSize !== 14) attrs["data-ui-size"] = String(settings.uiFontSize);
  // v1.2.0: the strength of borders and hover surfaces, and how wide the conversation is.
  if (settings.uiContrast && settings.uiContrast !== 100) {
    attrs["data-ui-contrast"] = "custom";
    vars["--ui-contrast"] = String(Math.min(115, Math.max(85, settings.uiContrast)) / 100);
  }
  if (settings.chatWidth && settings.chatWidth !== "comfortable") attrs["data-chat-width"] = settings.chatWidth;
  if (settings.uiFont && settings.uiFont !== "system") attrs["data-ui-font"] = settings.uiFont; // v1.3.0
  if (settings.codeFont && settings.codeFont !== "system") attrs["data-code-font"] = settings.codeFont;
  if (settings.codeFontCustom) vars["--font-mono"] = `${JSON.stringify(settings.codeFontCustom)}, monospace`;
  if (settings.codeThemeLight && settings.codeThemeLight !== "app") attrs["data-code-light"] = settings.codeThemeLight;
  if (settings.codeThemeDark && settings.codeThemeDark !== "app") attrs["data-code-dark"] = settings.codeThemeDark;
  if (settings.reduceMotion) attrs["data-motion"] = "reduce";
  if (settings.wrapCode) attrs["data-wrap-code"] = "on";
  if (settings.diffColors && settings.diffColors !== "red-green") attrs["data-diff-colors"] = settings.diffColors;
  if (settings.codeFontSize) {
    attrs["data-code-size"] = String(settings.codeFontSize);
    vars["--code-font-size"] = `${settings.codeFontSize}px`;
  }
  vars["--tab-size"] = String(settings.tabSize ?? 4);
  return { attrs, vars };
}

const ATTRS = ["data-ui-font", "data-ui-contrast", "data-chat-width", "data-accent", "data-palette", "data-density", "data-ui-size", "data-code-font", "data-code-light", "data-code-dark", "data-motion", "data-wrap-code", "data-diff-colors", "data-code-size"];
const VARS = ["--ui-contrast", "--code-font-size", "--tab-size", "--font-mono"];

// Called with the settings as the server sent them, so a field that was reset is gone here too.
export function applyLook(settings: Partial<Settings>): void {
  current = settings;
  setMathRendering(settings.renderMath !== false);
  const root = document.documentElement;
  const look = lookOf(settings);
  for (const name of ATTRS) {
    if (look.attrs[name] === undefined) root.removeAttribute(name);
    else root.setAttribute(name, look.attrs[name]);
  }
  for (const name of VARS) {
    if (look.vars[name] === undefined) root.style.removeProperty(name);
    else root.style.setProperty(name, look.vars[name]);
  }
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify(look));
  } catch {
    // Private mode: the look is applied after the first paint instead.
  }
  wire();
}

// Only when the app starts, and not in a window that shows a single thread.
let started = false;
export function applyStartMode(settings: Partial<Settings>): void {
  const start = settings.startMode;
  if (started || new URLSearchParams(location.search).has("rute")) return;
  started = true;
  if ((start === "chat" || start === "code") && mode() !== start) setMode(start);
}

// Asks for permission from a click in Innstillinger. Returns whether notifications may be shown.
export async function allowNotifications(): Promise<boolean> {
  if (typeof Notification === "undefined") return false;
  if (Notification.permission === "default") await Notification.requestPermission().catch(() => undefined);
  return Notification.permission === "granted";
}

type ThreadNoticeKind = "done" | "error" | "approval" | "question";

function noticeText(thread: Thread, kind: ThreadNoticeKind): string {
  if (kind === "error") return t("«{title}» stoppet med en feil.", { title: thread.title });
  if (kind === "approval") return t("«{title}» trenger godkjenning.", { title: thread.title });
  if (kind === "question") return t("«{title}» venter på svar.", { title: thread.title });
  return t("«{title}» er ferdig.", { title: thread.title });
}

function privateNoticeText(kind: ThreadNoticeKind): string {
  if (kind === "error") return t("En tråd stoppet med en feil.");
  if (kind === "approval") return t("En tråd trenger godkjenning.");
  if (kind === "question") return t("En tråd venter på svar.");
  return t("En tråd er ferdig.");
}

function isThreadOpenInView(threadId: string): boolean {
  if (settingsOpen()) return false;
  const key = scope();
  if (!key) return false;
  return gridFor(key).panes().some((pane) => pane.threadId() === threadId);
}

function isAppFocused(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

function notify(thread: Thread, kind: ThreadNoticeKind): void {
  const modeChoice = threadNotificationsOf(current);
  const text = noticeText(thread, kind);
  const openTarget = () => {
    setSettingsOpen(null);
    const live = app.threads[thread.id] ?? thread;
    void openThread(live);
  };

  if (modeChoice === "sound" && !current.soundChime) playChime(kind === "approval" || kind === "question" ? "waiting" : "done", "clear");

  const eventEnabled = (kind === "done" ? current.notifyOnDone : kind === "error" ? current.notifyOnError : kind === "approval" ? current.notifyOnApproval : current.notifyOnQuestion) !== false;
  if (eventEnabled && modeChoice !== "off" && typeof Notification !== "undefined" && Notification.permission === "granted") {
    const legacyUnfocusedOnly = current.notifyOnDone === "unfocused" && current.threadNotifications === undefined;
    const focused = isAppFocused();
    const shouldShowSystem = current.notifyOnDone === "always"
      || !focused
      || (!legacyUnfocusedOnly && !current.inAppNotifications);
    if (shouldShowSystem) {
      try {
        const note = new Notification("Agentic Desktop", { body: current.hideNotificationTitle ? privateNoticeText(kind) : text, tag: `ad-turn-${thread.id}-${kind}` });
        note.onclick = () => {
          window.focus();
          openTarget();
        };
      } catch {
        // Some browsers only allow notifications from a service worker.
      }
    }
  }

  // In-app toast when another thread finishes, fails or needs input/approval while the app has focus.
  if (current.inAppNotifications === true && isAppFocused() && !isThreadOpenInView(thread.id)) {
    toast(text, kind === "error" ? "error" : "info", { label: t("Åpne"), run: openTarget });
  }
}

let wired = false;
const wasRunning = new Map<string, boolean>();
const prevApprovals = new Map<string, number>();
const prevQuestions = new Map<string, number>();

function wire(): void {
  if (wired) return;
  wired = true;
  const startedAt = new Map<string, number>();
  const unlock = () => {
    if (current.soundChime && current.soundChime !== "off" || threadNotificationsOf(current) === "sound") prepareSound();
  };
  addEventListener("pointerdown", unlock, { passive: true });
  addEventListener("keydown", unlock);
  for (const thread of Object.values(app.threads)) {
    if (!thread) continue;
    if (thread.running) startedAt.set(thread.id, performance.now());
    wasRunning.set(thread.id, thread.running);
    prevApprovals.set(thread.id, thread.pendingApprovals ?? 0);
    prevQuestions.set(thread.id, thread.pendingQuestions ?? 0);
  }
  on("thread.changed", ({ thread }) => {
    const beforeRun = wasRunning.get(thread.id) ?? false;
    const beforeApprovals = prevApprovals.get(thread.id) ?? 0;
    const beforeQuestions = prevQuestions.get(thread.id) ?? 0;
    const nextApprovals = thread.pendingApprovals ?? 0;
    const nextQuestions = thread.pendingQuestions ?? 0;
    wasRunning.set(thread.id, thread.running);
    prevApprovals.set(thread.id, nextApprovals);
    prevQuestions.set(thread.id, nextQuestions);

    if (!beforeRun && thread.running) startedAt.set(thread.id, performance.now());
    const since = startedAt.get(thread.id);
    if (!thread.running) startedAt.delete(thread.id);
    const level = current.soundChime ?? "off";
    if (nextApprovals + nextQuestions > 0 && beforeApprovals + beforeQuestions === 0) playChime("waiting", level);
    else if (beforeRun && !thread.running && thread.lastStatus === "done" && since !== undefined && performance.now() - since >= 8000)
      playChime("done", level);

    if (nextApprovals > beforeApprovals) {
      notify(thread, "approval");
      return;
    }
    if (nextQuestions > beforeQuestions) {
      notify(thread, "question");
      return;
    }
    if (beforeRun && !thread.running && (thread.lastStatus === "done" || thread.lastStatus === "error")) {
      notify(thread, thread.lastStatus);
    }
  });
  addEventListener("beforeunload", (event) => {
    if (!current.confirmQuit || !Object.values(app.threads).some((t) => t?.running)) return;
    event.preventDefault(); // enough for the browser to ask, in current Chrome and Firefox
  });
}
