// Runs a shell command in its own process group, so stop and timeout reach everything it started.
import { spawn } from "node:child_process";
import type { RunRedaction } from "./redact.ts";

export interface CommandOptions {
  command: string;
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal: AbortSignal;
  onOutput: (text: string) => void;
  input?: string; // written to stdin, which is then closed; without it stdin is /dev/null
  redact?: RunRedaction;
}

export interface CommandResult {
  exitCode: number | null;
  output: string; // stdout and stderr as they came
  stdout: string; // the same, kept apart, for hooks (server/src/hooks.ts)
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
}

const MAX_KEPT_CHARS = 200_000;
const KILL_GRACE_MS = 1500;
const CLOSE_GRACE_MS = 100;

export function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

export function runCommand(options: CommandOptions): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn("bash", ["-c", options.command], {
      cwd: options.cwd,
      env: options.env,
      detached: true, // A new process group, led by the child.
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    const pid = child.pid;
    // Always piped (see stdio above); the conditional stdio only loses the tuple type.
    const out = child.stdout!;
    const err = child.stderr!;
    if (options.input !== undefined && child.stdin) {
      // A command that never reads stdin closes it early: that is not an error.
      child.stdin.on("error", () => undefined);
      child.stdin.end(options.input);
    }
    let output = "";
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const sanitizeOut = options.redact?.stream();
    const sanitizeErr = options.redact?.stream();
    const sanitizeCombined = options.redact?.stream();
    const appendOutput = (text: string) => {
      if (!text) return;
      output = (output + text).slice(-MAX_KEPT_CHARS);
      options.onOutput(text);
    };
    const onData = (text: string, which: "stdout" | "stderr") => {
      if (which === "stdout") stdout = (stdout + text).slice(-MAX_KEPT_CHARS);
      else stderr = (stderr + text).slice(-MAX_KEPT_CHARS);
      appendOutput(sanitizeCombined ? sanitizeCombined(text) : text);
    };
    out.setEncoding("utf8").on("data", (text: string) => onData(sanitizeOut ? sanitizeOut(text) : text, "stdout"));
    err.setEncoding("utf8").on("data", (text: string) => onData(sanitizeErr ? sanitizeErr(text) : text, "stderr"));

    const terminate = () => {
      if (pid === undefined) return;
      killGroup(pid, "SIGTERM");
      killTimer = setTimeout(() => killGroup(pid, "SIGKILL"), KILL_GRACE_MS);
    };
    const onAbort = () => {
      cancelled = true;
      terminate();
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      terminate();
    }, options.timeoutMs);
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener("abort", onAbort, { once: true });

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(killTimer);
      options.signal.removeEventListener("abort", onAbort);
      // Background jobs die with the command. They would otherwise outlive the app.
      if (pid !== undefined) killGroup(pid, "SIGKILL");
      if (sanitizeOut) onData(sanitizeOut("", true), "stdout");
      if (sanitizeErr) onData(sanitizeErr("", true), "stderr");
      if (sanitizeCombined) appendOutput(sanitizeCombined("", true));
      child.stdin?.destroy();
      out.destroy();
      err.destroy();
      resolve({ exitCode, output, stdout, stderr, timedOut, cancelled });
    };

    child.on("error", (error) => {
      const text = `Kunne ikke starte kommandoen: ${error.message}\n`;
      const safe = options.redact?.text(text) ?? text;
      output += safe;
      stderr += safe;
      finish(null);
    });
    // "close" waits for the pipes, which a background job can hold open forever.
    child.on("close", (code) => finish(code));
    child.on("exit", (code) => setTimeout(() => finish(code), CLOSE_GRACE_MS));
  });
}
