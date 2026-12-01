import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { sourceText } from "../../../shared/i18n.ts";
import { RunRedaction } from "../agent/redact.ts";
import { LineFramer } from "../rpc/jsonrpc-stdio.ts";
import { boundedText, compareSemver } from "./app-release.ts";

export interface HarnessEnvironment {
  home: string;
  env: () => NodeJS.ProcessEnv;
  secrets?: () => string[];
}

export async function executable(file: string): Promise<string | undefined> {
  try {
    await access(file, constants.X_OK);
    if ((await stat(file)).isFile()) return file;
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

export async function findExecutable(name: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter).filter((dir) => path.isAbsolute(dir))) {
    const file = await executable(path.join(dir, process.platform === "win32" ? name + ".exe" : name));
    if (file) return file;
  }
}

export function releaseSource(base: string): URL {
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw new Error(sourceText("Ugyldig nedlastingsadresse"));
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

export async function releaseJson(url: URL, signal: AbortSignal, accept: string): Promise<unknown> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const response = await boundedText(url, deadline, 1024 * 1024, (next) =>
    next.origin === url.origin && !next.username && !next.password, accept);
  try { return JSON.parse(response); }
  catch { throw new Error(sourceText("Ugyldig svar fra oppdateringskilden")); }
}

export function versionTag(value: unknown): string {
  if (typeof value !== "string" || value.length > 100) throw new Error(sourceText("Ugyldig versjonsnummer"));
  compareSemver(value, value);
  return value.replace(/^v/, "");
}

export async function probeVersion(file: string, context: HarnessEnvironment, signal: AbortSignal): Promise<string> {
  let version: string | undefined;
  await runHarnessCommand(file, ["--version"], {
    cwd: context.home, env: context.env(), signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    onLog(line) {
      const match = /(?:^|\s)(v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)(?=\s|$)/.exec(line);
      if (match && version === undefined) version = match[1];
    },
  });
  if (!version) throw new Error(sourceText("Kunne ikke lese installert versjon."));
  return versionTag(version);
}

const EXIT_DRAIN_MS = 1000;

export function runHarnessCommand(file: string, args: string[], options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  onLog: (line: string) => void;
  secrets?: string[];
}): Promise<void> {
  const { cwd, env, signal, onLog } = options;
  signal.throwIfAborted();
  const redact = new RunRedaction();
  for (const secret of options.secrets ?? []) redact.add(secret);
  return new Promise((resolve, reject) => {
    const posix = process.platform !== "win32";
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: posix, windowsHide: true });
    const framers = [child.stdout, child.stderr].map((stream) => {
      const framer = new LineFramer(4096, (bytes) => {
        const line = redact.text(bytes.toString("utf8")).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
          .replace(/[\x00-\x08\x0a-\x1f\x7f]/g, "").trimEnd();
        if (line) onLog(line);
      }, () => undefined);
      stream.on("data", (bytes: Buffer) => { if (!signal.aborted) framer.push(bytes); });
      return framer;
    });

    const kill = (value: NodeJS.Signals) => {
      if (!child.pid) return;
      try { process.kill(posix ? -child.pid : child.pid, value); }
      catch { /* The process can exit just before the signal is delivered. */ }
    };
    let escalation: NodeJS.Timeout | undefined;
    let drain: NodeJS.Timeout | undefined;
    const abort = () => {
      kill("SIGTERM");
      escalation = setTimeout(() => kill("SIGKILL"), 1000);
    };
    signal.addEventListener("abort", abort, { once: true });
    child.once("error", reject);
    // "close" waits for both pipes. A process the command left behind in another session keeps
    // them open, so the pipes are closed here shortly after the command itself has exited.
    child.once("exit", () => {
      drain = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, EXIT_DRAIN_MS);
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", abort);
      clearTimeout(escalation);
      clearTimeout(drain);
      if (signal.aborted) {
        kill("SIGKILL");
        reject(signal.reason);
      } else {
        for (const framer of framers) framer.flush();
        if (code === 0) resolve();
        else reject(new Error(sourceText("Harness-kommandoen mislyktes.")));
      }
    });
  });
}
