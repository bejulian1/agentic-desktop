import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type ParentProps } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { get, post } from "../lib/api";
import { t } from "../lib/i18n";
import { app, report } from "../state/app";
import { formatClock, useClock } from "../state/clock";
import { gridFor } from "../state/grid";
import { isAcpWorkspace } from "../state/workspace-kind";
import { confirmDialog } from "./dialogs";
import "../styles/acp-terminals.css";

interface AgentTerminal {
  id: string;
  command: string;
  cwd: string;
  startedAt: number;
  exited: boolean;
  exitCode: number | null;
  tail: string;
}

function stripAnsi(text: string): string {
  return text
    .replace(/(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, "")
    .replace(/(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])[^\x1b\x9c]*(?:\x1b\\|\x9c|$)/g, "")
    .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|\x1b[ -/]*[@-~]|[\x1b\x80-\x9f]/g, "");
}

function TerminalOutput(props: { tail: string }) {
  let output!: HTMLPreElement;
  const text = createMemo(() => stripAnsi(props.tail));
  createEffect(on(text, () => { output.scrollTop = output.scrollHeight; }));
  return <pre ref={output} class="agent-terminal-output" tabIndex={0} aria-label={t("Utdata fra kommandoen")}>{text()}</pre>;
}

function TerminalClock(props: { startedAt: number }) {
  const now = useClock();
  return <span class="agent-terminal-clock">{formatClock(now() - props.startedAt)}</span>;
}

function TerminalRow(props: { terminal: AgentTerminal; stop: () => Promise<void>; stopping: () => boolean }) {
  const term = props.terminal;
  const [expanded, setExpanded] = createSignal(false);
  return <li class="agent-terminal-row">
    <code class="agent-terminal-command" title={term.command}>{term.command}</code>
    <span class="agent-terminal-cwd" title={term.cwd}>{t("i {cwd}", { cwd: term.cwd })}</span>
    <div class="agent-terminal-actions">
      <Show when={!term.exited}>
        <TerminalClock startedAt={term.startedAt} />
        <button type="button" class="btn" disabled={props.stopping()} onClick={() => void props.stop()}>{t("Stopp")}</button>
      </Show>
      <button type="button" class="btn" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>
        {expanded() ? t("Skjul utdata") : t("Vis utdata")}
      </button>
    </div>
    <Show when={expanded()}><TerminalOutput tail={term.tail} /></Show>
  </li>;
}

function TerminalSection(props: ParentProps) {
  return <section class="agent-terminal-list" aria-labelledby="agent-terminal-list-title">
    <h2 id="agent-terminal-list-title">{t("Agentens kommandoer")}</h2>
    {props.children}
  </section>;
}

function EmptyTerminals() {
  return <p class="agent-terminal-status">{t("Ingen agentkommandoer kjører")}</p>;
}

function FocusedAgentTerminals(props: { threadId: string }) {
  const url = `/api/threads/${encodeURIComponent(props.threadId)}/agent-terminals`;
  const [terminals, setTerminals] = createStore<AgentTerminal[]>([]);
  const [load, setLoad] = createSignal<"loading" | "ready" | "error">("loading");
  const [stopping, setStopping] = createSignal(false);
  const thread = () => app.threads[props.threadId];
  let mounted = true;
  let revision = 0;
  let inFlight = false;

  const refresh = async () => {
    const request = ++revision;
    inFlight = true;
    try {
      const next = await get<AgentTerminal[]>(url);
      if (mounted && revision === request) {
        setTerminals(reconcile(next));
        setLoad("ready");
      }
    } catch {
      if (mounted && revision === request) setLoad("error");
    } finally {
      if (revision === request) inFlight = false;
    }
  };

  onCleanup(() => { mounted = false; });
  createEffect(on(() => thread()?.running, (running) => {
    void refresh();
    if (!running) return;
    const poll = setInterval(() => { if (!inFlight) void refresh(); }, 1000);
    onCleanup(() => clearInterval(poll));
  }));

  const stop = async (terminal: AgentTerminal) => {
    if (stopping()) return;
    setStopping(true);
    try {
      if (thread()?.pendingApprovals && !await confirmDialog({
        title: t("Stoppe kommandoen?"),
        text: t("Tråden venter på godkjenning. Vil du stoppe denne kommandoen?"),
        confirm: t("Stopp"),
        danger: true,
      })) return;
      if (!mounted || terminal.exited) return;
      await post(`${url}/${encodeURIComponent(terminal.id)}/kill`);
      if (mounted) await refresh();
    } catch (error) {
      report(error);
    } finally {
      setStopping(false);
    }
  };

  return <Show when={isAcpWorkspace() || terminals.length > 0}>
    <TerminalSection>
      <Show when={load() === "error"}>
        <p class="agent-terminal-status" role="status">{t("Kunne ikke hente agentens kommandoer")}</p>
      </Show>
      <Show when={terminals.length > 0} fallback={<Show when={load() === "ready"}><EmptyTerminals /></Show>}>
        <ul>
          <For each={terminals}>{(terminal) =>
            <TerminalRow terminal={terminal} stopping={stopping} stop={() => stop(terminal)} />
          }</For>
        </ul>
      </Show>
    </TerminalSection>
  </Show>;
}

export function AgentTerminalList(props: { projectId: string }) {
  const focusedThreadId = () => {
    const id = gridFor(props.projectId).focusedThreadId();
    return id && app.threads[id] ? id : undefined;
  };
  return <Show when={focusedThreadId()} keyed fallback={
    <Show when={isAcpWorkspace()}><TerminalSection><EmptyTerminals /></TerminalSection></Show>
  }>
    {(id) => <FocusedAgentTerminals threadId={id} />}
  </Show>;
}
