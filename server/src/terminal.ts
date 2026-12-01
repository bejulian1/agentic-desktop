// Real PTYs that outlive the panel and the page: output is kept for replay, and any number of
// windows can attach to the same terminal.
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import pty, { type IPty } from "node-pty";
import type { DrawerTerminal, Project, ServerMessage } from "../../shared/protocol.ts";

const REPLAY_CHARS = 256 * 1024;
const FLUSH_MS = 4;
const MAX_BUFFERED = 4 * 1024 * 1024;
const MAX_TERMINALS = 16;
/** Scope of the private setup terminals (drivers/setup.ts). Project ids are UUIDs, so this never clashes. */
export const SETUP_TERMINALS = "driver-setup";

export interface TerminalClient {
  send(message: ServerMessage): void;
  buffered(): number;
}

interface Terminal {
  id: string;
  projectId: string;
  title: string;
  drawer?: { shell: string; cwd: string };
  pty: IPty;
  replay: string;
  pending: string;
  flushTimer?: NodeJS.Timeout;
  resumeTimer?: NodeJS.Timeout;
  clients: Set<TerminalClient>;
  exited: boolean;
  exitCode: number | null;
  exitWaiters: Array<(exitCode: number | null) => void>;
  outputListeners: Set<(text: string) => void>;
  startedAt: number;
  exitedAt: number | null;
  closing?: Promise<void>;
  /** Kept from watchers: the server list and other observers never see its output. */
  private?: boolean;
}

export class Terminals {
  private setupTerminals = new Map<string, string>();
  private terminals = new Map<string, Terminal>();
  private env: () => Record<string, string>;
  // Read-only observers of every terminal's output, for the list of servers (servers.ts).
  readonly watchers = new Set<(terminal: { terminalId: string; projectId: string; title: string; pid: number }, text: string) => void>();

  constructor(env: () => Record<string, string>) {
    this.env = env;
  }

  list(projectId: string, surface?: "panel"): Array<{ terminalId: string; title: string; exited: boolean }> {
    return [...this.terminals.values()]
      .filter((t) => t.projectId === projectId && (surface !== "panel" || !t.drawer))
      .map((t) => ({ terminalId: t.id, title: t.title, exited: t.exited }));
  }

  listDrawer(projectId: string): DrawerTerminal[] {
    return [...this.terminals.values()].flatMap((t) =>
      t.projectId === projectId && t.drawer && !t.closing
        ? [{ terminalId: t.id, ...t.drawer, exited: t.exited }]
        : []);
  }

  openDrawer(project: Project): DrawerTerminal {
    const file = process.env.SHELL || "/bin/bash";
    const drawer = { shell: basename(file), cwd: project.path };
    const terminal = this.spawn(project, { title: drawer.shell, file, args: [], cols: 80, rows: 24, drawer });
    return { terminalId: terminal.id, ...drawer, exited: terminal.exited };
  }

  attachDrawer(client: TerminalClient, options: { projectId: string; terminalId: string; cols: number; rows: number }): void {
    const terminal = this.terminals.get(options.terminalId);
    if (!terminal?.drawer || terminal.projectId !== options.projectId || terminal.closing) {
      client.send({ type: "terminal.closed", terminalId: options.terminalId });
      return;
    }
    this.attach(client, terminal, options.cols, options.rows);
  }

  /** One login or install terminal per agent; opening another closes the previous one. */
  openSetup(options: { key: string; title: string; file: string; args: string[]; cwd: string; extraEnv?: Record<string, string> }): { terminalId: string; projectId: string } {
    const previous = this.setupTerminals.get(options.key);
    if (previous) void this.close(previous);
    const scope: Project = { id: SETUP_TERMINALS, name: options.title, path: options.cwd, permissionMode: "ask", createdAt: 0, lastUsedAt: 0, color: null, icon: null, defaultModelId: null, pinned: false };
    const terminal = this.spawn(scope, {
      title: options.title, file: options.file, args: options.args, cols: 100, rows: 30, extraEnv: options.extraEnv,
      drawer: { shell: options.title, cwd: options.cwd }, private: true,
    });
    this.setupTerminals.set(options.key, terminal.id);
    return { terminalId: terminal.id, projectId: SETUP_TERMINALS };
  }

  closeDrawer(projectId: string, terminalId: string): Promise<void> | undefined {
    const terminal = this.terminals.get(terminalId);
    if (terminal?.drawer && terminal.projectId === projectId) return this.close(terminalId);
  }

  // Round 12 (SPEC 26.2): the same, with when each started and ended, for Økt.
  timed(projectId: string): Array<{ terminalId: string; title: string; exited: boolean; startedAt: number; exitedAt: number | null }> {
    return [...this.terminals.values()]
      .filter((t) => t.projectId === projectId)
      .map((t) => ({ terminalId: t.id, title: t.title, exited: t.exited, startedAt: t.startedAt, exitedAt: t.exitedAt }));
  }

  // Attaches to an existing terminal, or starts a new shell in the project folder.
  open(client: TerminalClient, project: Project, options: { terminalId?: string; cols: number; rows: number }): void {
    const existing = options.terminalId ? this.terminals.get(options.terminalId) : undefined;
    const terminal = existing?.projectId === project.id && !existing.drawer
      ? existing
      : this.spawn(project, { title: "Terminal", file: process.env.SHELL || "/bin/bash", args: [], cols: options.cols, rows: options.rows });
    this.attach(client, terminal, options.cols, options.rows);
  }

  private attach(client: TerminalClient, terminal: Terminal, cols: number, rows: number): void {
    this.flush(terminal);
    terminal.clients.add(client);
    if (!terminal.exited) terminal.pty.resize(clamp(cols, 2, 500), clamp(rows, 1, 300));
    client.send({ type: "terminal.opened", terminalId: terminal.id, projectId: terminal.projectId, title: terminal.title, replay: terminal.replay, ...(terminal.drawer ? { surface: "drawer" as const } : {}) });
    if (terminal.exited) client.send({ type: "terminal.exit", terminalId: terminal.id, code: terminal.exitCode });
  }

  // A command in a visible terminal tab. Used by playtest.
  spawnCommand(project: Project, title: string, command: string, extraEnv: Record<string, string>, surface?: "drawer"): string {
    const drawer = surface === "drawer" ? { shell: title, cwd: project.path } : undefined;
    const terminal = this.spawn(project, { title, file: "bash", args: ["-c", command], cols: 100, rows: 30, extraEnv, drawer });
    return terminal.id;
  }

  // v1.3.0: a project action (T3 Code's project scripts) in its own tab. Runs through an
  // interactive shell so user PATH/tools (nvm, pyenv, asdf, aliases) match the Terminal tab, then
  // stays interactive afterwards. The command goes in an env variable, never shell arguments.
  runAction(project: Project, title: string, command: string): string {
    const shell = process.env.SHELL || "/bin/bash";
    const base = shell.split("/").pop() ?? "";
    const runner = base === "bash" || base === "zsh" ? shell : "/bin/bash";
    const script = 'cmd=$AGENTIC_ACTION_COMMAND; unset AGENTIC_ACTION_COMMAND; printf "\\033[2m$ %s\\033[0m\\n" "$cmd"; eval "$cmd"; exec "$AGENTIC_ACTION_SHELL" -i';
    const terminal = this.spawn(project, { title, file: runner, args: ["-ic", script], cols: 100, rows: 30, extraEnv: { AGENTIC_ACTION_COMMAND: command, AGENTIC_ACTION_SHELL: shell } });
    return terminal.id;
  }

  onOutput(terminalId: string, listener: (text: string) => void): () => void {
    const terminal = this.terminals.get(terminalId);
    terminal?.outputListeners.add(listener);
    return () => terminal?.outputListeners.delete(listener);
  }

  waitForExit(terminalId: string): Promise<number | null> {
    const terminal = this.terminals.get(terminalId);
    if (!terminal || terminal.exited) return Promise.resolve(terminal?.exitCode ?? null);
    return new Promise((resolve) => terminal.exitWaiters.push(resolve));
  }

  isExited(terminalId: string): boolean {
    return this.terminals.get(terminalId)?.exited ?? true;
  }

  private spawn(project: Project, options: { title: string; file: string; args: string[]; cols: number; rows: number; extraEnv?: Record<string, string>; drawer?: Terminal["drawer"]; private?: boolean }): Terminal {
    if (this.terminals.size >= MAX_TERMINALS) throw new Error("For mange åpne terminaler");
    const child = pty.spawn(options.file, options.args, {
      name: "xterm-256color",
      cols: clamp(options.cols, 2, 500),
      rows: clamp(options.rows, 1, 300),
      cwd: project.path,
      env: { ...this.env(), ...options.extraEnv, TERM: "xterm-256color", COLORTERM: "truecolor" },
    });
    const terminal: Terminal = {
      id: randomUUID(),
      projectId: project.id,
      title: options.title,
      drawer: options.drawer,
      pty: child,
      replay: "",
      pending: "",
      clients: new Set(),
      exited: false,
      exitCode: null,
      exitWaiters: [],
      outputListeners: new Set(),
      startedAt: Date.now(),
      exitedAt: null,
      private: options.private,
    };
    this.terminals.set(terminal.id, terminal);
    child.onData((data) => {
      terminal.pending += data;
      for (const listener of terminal.outputListeners) listener(data);
      if (!terminal.private) for (const watcher of this.watchers) watcher({ terminalId: terminal.id, projectId: terminal.projectId, title: terminal.title, pid: child.pid }, data);
      terminal.flushTimer ??= setTimeout(() => this.flush(terminal), FLUSH_MS);
    });
    child.onExit(({ exitCode }) => {
      this.flush(terminal);
      terminal.exited = true;
      terminal.exitedAt = Date.now();
      terminal.exitCode = exitCode;
      clearTimeout(terminal.resumeTimer);
      for (const client of terminal.clients) client.send({ type: "terminal.exit", terminalId: terminal.id, code: exitCode });
      for (const resolve of terminal.exitWaiters.splice(0)) resolve(exitCode);
    });
    return terminal;
  }

  private flush(terminal: Terminal): void {
    clearTimeout(terminal.flushTimer);
    terminal.flushTimer = undefined;
    if (!terminal.pending) return;
    const data = terminal.pending;
    terminal.pending = "";
    terminal.replay = trimReplay(terminal.replay + data);
    let slow = false;
    for (const client of terminal.clients) {
      client.send({ type: "terminal.output", terminalId: terminal.id, data });
      if (client.buffered() > MAX_BUFFERED) slow = true;
    }
    if (slow) this.pauseUntilDrained(terminal);
  }

  private pauseUntilDrained(terminal: Terminal): void {
    if (terminal.resumeTimer || terminal.exited) return;
    terminal.pty.pause();
    const check = () => {
      terminal.resumeTimer = undefined;
      if (terminal.exited) return;
      if ([...terminal.clients].some((c) => c.buffered() > MAX_BUFFERED)) terminal.resumeTimer = setTimeout(check, 50);
      else terminal.pty.resume();
    };
    terminal.resumeTimer = setTimeout(check, 50);
  }

  input(terminalId: string, data: string): void {
    const terminal = this.terminals.get(terminalId);
    if (terminal && !terminal.exited) terminal.pty.write(data);
  }

  resize(terminalId: string, cols: number, rows: number): void {
    const terminal = this.terminals.get(terminalId);
    if (terminal && !terminal.exited) terminal.pty.resize(clamp(cols, 2, 500), clamp(rows, 1, 300));
  }

  async close(terminalId: string): Promise<void> {
    const terminal = this.terminals.get(terminalId);
    if (!terminal) return;
    return terminal.closing ??= this.finishClose(terminal);
  }

  private async finishClose(terminal: Terminal): Promise<void> {
    await stopProcess(terminal);
    this.flush(terminal);
    this.terminals.delete(terminal.id);
    for (const [key, id] of this.setupTerminals) if (id === terminal.id) this.setupTerminals.delete(key);
    if (terminal.drawer) {
      for (const client of terminal.clients) client.send({ type: "terminal.closed", terminalId: terminal.id });
    }
    terminal.clients.clear();
    for (const resolve of terminal.exitWaiters.splice(0)) resolve(null);
  }

  // Round 12 (SPEC 26.2): Stopp in Økt ends the process; the tab stays, with its output, as ended.
  async stop(terminalId: string): Promise<void> {
    const terminal = this.terminals.get(terminalId);
    if (terminal) await stopProcess(terminal);
  }

  detach(client: TerminalClient, terminalId?: string): void {
    if (terminalId !== undefined) {
      this.terminals.get(terminalId)?.clients.delete(client);
      return;
    }
    for (const terminal of this.terminals.values()) terminal.clients.delete(client);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.terminals.keys()].map((id) => this.close(id)));
  }
}

function stopProcess(terminal: Terminal): Promise<void> {
  if (terminal.exited) return Promise.resolve();
  return new Promise((resolve) => {
    terminal.exitWaiters.push(() => resolve());
    const { pid } = terminal.pty;
    signalGroup(pid, "SIGHUP");
    signalGroup(pid, "SIGTERM");
    setTimeout(() => signalGroup(pid, "SIGKILL"), 1000).unref();
    // Exit can get lost if the master closes first.
    setTimeout(resolve, 2500).unref();
  });
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal); // The PTY child leads its own session and group.
  } catch {
    // Already gone.
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.floor(Number(value)) || min, min), max);
}

function trimReplay(text: string): string {
  if (text.length <= REPLAY_CHARS) return text;
  const cut = text.slice(-REPLAY_CHARS);
  const newline = cut.indexOf("\n"); // Do not start in the middle of an escape sequence.
  return newline === -1 ? cut : cut.slice(newline + 1);
}
