// Setup of the built-in agent harnesses in three steps (Innstillinger → Agenter & motorer):
// 1. Installer CLI, 2. Logg inn / autentiser, 3. Test og aktiver. The catalog below owns each
// harness's packages, binaries, fixed login command and read-only auth check. Nothing here runs a
// shell: every command is a fixed argv, with closed stdin and a timeout that kills its process group.
import { spawn } from "node:child_process";
import { access, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { sourceText } from "../../../shared/i18n.ts";
import type { DriverAvailability, DriverSetupAuthState, DriverSetupBinary, DriverSetupStage, DriverSetupStatus, DriverSetupStep } from "../../../shared/protocol.ts";
import type { Store } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Terminals } from "../terminal.ts";
import { executable, findExecutable, releaseSource, runHarnessCommand, type HarnessEnvironment } from "../updates/harness-process.ts";
import { managedHarnessFile, managedHarnessPrefix } from "../updates/npm-harness.ts";
import { updateError } from "../updates/registry.ts";
import type { DriverRegistry } from "./registry.ts";
import type { AgentDriver } from "./types.ts";

type AuthCheck = "claude" | "codex" | "gemini" | "opencode" | "cursor" | "copilot" | "kiro" | "discovery";

export interface SetupPlan {
  id: string;
  /** npm packages installed together into the app's managed prefix. */
  packages: readonly string[];
  npmFlags?: readonly string[];
  /** Installer instructions shown to the user. */
  customInstallCommand?: string;
  /** The managed prefix the driver resolves its executable from (updates/npm-harness.ts). */
  prefix: string;
  /** The CLI the user signs in with, then older names. */
  cli: readonly string[];
  /** The ACP adapter when it is a separate executable, then older names. */
  adapter?: readonly string[];
  /** Fixed argv; the first item is resolved like `cli`. */
  login: readonly string[];
  auth: AuthCheck;
  /** Read-only model listing used when the agent is only initialized in step 3 (Gemini). */
  modelList?: readonly string[];
  /** Older CLIs only know an experimental ACP flag; `--help` tells which one this install has. */
  acpFlag?: { current: string; legacy: string };
}

/** A driver whose adapter can be started with the older ACP flag (AcpAgentDriver). */
interface LegacyFlagDriver { useLegacyArgs(legacy: boolean): void }
const legacyCapable = (driver: AgentDriver): driver is AgentDriver & LegacyFlagDriver =>
  typeof (driver as Partial<LegacyFlagDriver>).useLegacyArgs === "function";

export const SETUP_PLANS: Readonly<Record<string, SetupPlan>> = {
  "acp:claude-code": {
    id: "acp:claude-code", packages: ["@anthropic-ai/claude-code", "@agentclientprotocol/claude-agent-acp"],
    prefix: "claude-agent-acp", cli: ["claude"], adapter: ["claude-agent-acp", "claude-code-acp"],
    login: ["claude", "auth", "login"], auth: "claude",
  },
  "acp:codex": {
    id: "acp:codex", packages: ["@openai/codex", "@agentclientprotocol/codex-acp"],
    prefix: "codex-acp", cli: ["codex"], adapter: ["codex-acp"], login: ["codex", "login"], auth: "codex",
  },
  "acp:gemini": {
    id: "acp:gemini", packages: ["@google/gemini-cli"], prefix: "gemini", cli: ["gemini"], login: ["gemini"], auth: "gemini",
    modelList: ["models", "list", "--output-format", "json"], acpFlag: { current: "--acp", legacy: "--experimental-acp" },
  },
  "acp:opencode": {
    id: "acp:opencode", packages: ["opencode-ai"], prefix: "opencode", cli: ["opencode"],
    login: ["opencode", "auth", "login"], auth: "opencode",
  },
  "acp:cursor": {
    id: "acp:cursor", packages: [], prefix: "cursor-agent", cli: ["cursor-agent", "agent"],
    login: ["cursor-agent", "login"], auth: "cursor", customInstallCommand: "curl https://cursor.com/install -fsS | bash",
  },
  "acp:copilot": {
    id: "acp:copilot", packages: ["@github/copilot"], prefix: "copilot", cli: ["copilot"],
    login: ["copilot", "login"], auth: "copilot",
  },
  "acp:kiro": {
    id: "acp:kiro", packages: [], prefix: "kiro-cli", cli: ["kiro-cli"],
    login: ["kiro-cli", "login"], auth: "kiro", customInstallCommand: "curl -fsSL https://cli.kiro.dev/install | bash",
  },
  // Wave 5: only Google's official installer and sign-in; the command is shown, never run for the user.
  "acp:antigravity": {
    id: "acp:antigravity", packages: [], prefix: "agy", cli: ["agy"],
    login: ["agy"], auth: "discovery",
    customInstallCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
  },
  // Wave 6: agents from the official ACP Registry. A native installer is only shown, never run;
  // sign-in status comes from the agent itself.
  "acp:goose": {
    id: "acp:goose", packages: [], prefix: "goose", cli: ["goose"], login: ["goose", "configure"], auth: "discovery",
    customInstallCommand: "curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | bash",
  },
  "acp:qwen-code": {
    id: "acp:qwen-code", packages: ["@qwen-code/qwen-code"], prefix: "qwen", cli: ["qwen"], login: ["qwen"], auth: "discovery",
  },
  "acp:mistral-vibe": {
    id: "acp:mistral-vibe", packages: [], prefix: "vibe-acp", cli: ["vibe-acp"], login: ["vibe"], auth: "discovery",
    customInstallCommand: "pip install mistral-vibe",
  },
  "acp:auggie": {
    id: "acp:auggie", packages: ["@augmentcode/auggie"], prefix: "auggie", cli: ["auggie"], login: ["auggie", "login"], auth: "discovery",
  },
  "acp:cline": {
    id: "acp:cline", packages: ["cline"], prefix: "cline", cli: ["cline"], login: ["cline", "auth"], auth: "discovery",
  },
  "acp:kilo": {
    id: "acp:kilo", packages: ["@kilocode/cli"], prefix: "kilo", cli: ["kilo", "kilocode"], login: ["kilo", "auth"], auth: "discovery",
  },
  "acp:junie": {
    id: "acp:junie", packages: [], prefix: "junie", cli: ["junie"], login: ["junie", "login"], auth: "discovery",
    customInstallCommand: "curl -fsSL https://junie.jetbrains.com/install.sh | bash",
  },
  "acp:kimi-code": {
    id: "acp:kimi-code", packages: ["@moonshot-ai/kimi-code"], prefix: "kimi", cli: ["kimi"], login: ["kimi"], auth: "discovery",
  },
  pi: {
    id: "pi", packages: ["@earendil-works/pi-coding-agent"], npmFlags: ["--ignore-scripts"], prefix: "pi", cli: ["pi"],
    login: ["pi"], auth: "discovery",
  },
};

export const installCommand = (plan: SetupPlan) =>
  plan.customInstallCommand ?? ["npm", "install", "-g", ...plan.npmFlags ?? [], ...plan.packages].join(" ");
const loginCommand = (plan: SetupPlan) => plan.login.join(" ");

const AUTH_ARGS = {
  claude: ["auth", "status"], codex: ["login", "status"], opencode: ["auth", "list"],
  cursor: ["status"], copilot: ["auth", "status"], kiro: ["whoami"],
} satisfies Record<Exclude<AuthCheck, "gemini" | "discovery">, readonly string[]>;
const SIGNED_OUT = /\b(?:not (?:logged|signed) in(?:to)?|not authenticated|unauthenticated|failed to (?:log|sign) in|(?:login|sign[- ]in|authentication) (?:is )?required|you (?:must|need to) (?:log|sign) in)\b/i;
const SIGNED_IN = /\b(?:(?:logged|signed) in|authenticated)\b/i;
const readyAuth = (state: DriverSetupAuthState) => state === "authenticated" || state === "configured" || state === "not-required";

const CLI_TIMEOUT_MS = 10_000;
const AUTH_TIMEOUT_MS = 15_000;
const READY_TIMEOUT_MS = 45_000;
const INSTALL_TIMEOUT_MS = 10 * 60_000;
const FRESH_PROBE_MS = 2 * 60_000;
const OUTPUT_LIMIT = 64 * 1024;
const LOG_LINES = 40;

interface Cached {
  cli?: { ok: boolean; binaries: DriverSetupBinary[]; error?: string; checkedAt: number };
  auth?: { state: DriverSetupAuthState; detail?: string; error?: string; checkedAt: number };
  probe?: { ok: boolean; modelCount: number; version?: string | null; error?: string; checkedAt: number };
  installing?: boolean;
}

export interface AutoDetectResult {
  detectedIds: string[];
  readyIds: string[];
  needsAuthIds: string[];
  missingIds: string[];
}

/** Runs a fixed argv with closed stdin. A timeout or abort kills its whole process group. */
export function capture(file: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; timeoutMs: number }):
  Promise<{ code: number | null; output: string }> {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const posix = process.platform !== "win32";
    const child = spawn(file, [...args], { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], detached: posix, windowsHide: true });
    let output = "";
    const read = (bytes: Buffer) => { if (output.length < OUTPUT_LIMIT) output += bytes.toString("utf8").slice(0, OUTPUT_LIMIT - output.length); };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    const kill = () => {
      if (child.pid) {
        try { process.kill(posix ? -child.pid : child.pid, "SIGKILL"); } catch { /* already gone */ }
      }
      child.stdout.destroy();
      child.stderr.destroy();
    };
    signal.addEventListener("abort", kill, { once: true });
    child.once("error", (error) => { signal.removeEventListener("abort", kill); reject(error); });
    child.once("close", (code) => {
      signal.removeEventListener("abort", kill);
      if (signal.aborted) reject(signal.reason);
      else resolve({ code, output: output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "") });
    });
  });
}

const VERSION = /(?:^|[\s(v])(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?=[\s),]|$)/m;

export interface DriverSetupOptions {
  drivers: DriverRegistry;
  store: Pick<Store, "settings">;
  terminals?: Pick<Terminals, "openSetup">;
  harness: HarnessEnvironment;
  /** True while «Oppdater» replaces this driver's harness. */
  updating?: (driverId: string) => boolean;
  /** Setup changed what a driver can do: publish it, and let queued turns continue. */
  changed: (driverId: string) => void;
  registryUrl?: string;
}

export class DriverSetup {
  private readonly state = new Map<string, Cached>();
  private readonly running = new Map<string, Promise<void>>();
  private readonly shutdown = new AbortController();
  private readonly options: DriverSetupOptions;

  constructor(options: DriverSetupOptions) {
    this.options = options;
  }

  /** Built-in drivers that can check themselves get the guided steps; other agents only report state. */
  plan(driver: AgentDriver | undefined): SetupPlan | undefined {
    const plan = driver && SETUP_PLANS[driver.id];
    return plan && driver.verify ? plan : undefined;
  }

  isInstalling(driverId: string): boolean { return this.state.get(driverId)?.installing === true; }

  status(driver: AgentDriver, availability: DriverAvailability | undefined): DriverSetupStatus | undefined {
    if (driver.kind === "direct") return undefined;
    const plan = this.plan(driver);
    const cached = this.state.get(driver.id) ?? {};
    const installed = availability?.installed ?? false;
    const cliOk = installed && (cached.cli?.ok ?? true);
    const binaries = cached.cli?.binaries ?? (availability?.command
      ? [{ name: availability.command, installed, version: installed ? availability.version ?? null : null }] : []);
    const state: DriverSetupAuthState = availability?.authState === "needs-auth" ? "needs-auth"
      : cached.auth?.state ?? (driver.kind === "pi" && availability?.authState === "ready" ? "authenticated" : "unknown");
    const enabled = this.options.store.settings().enabledExternalDrivers?.includes(driver.id) ?? false;
    // An agent activated before these steps existed stays ready until a test of it fails.
    const nextStep: DriverSetupStep | null = !cliOk ? 1 : state === "needs-auth" ? 2 : enabled && cached.probe?.ok !== false ? null : 3;
    return {
      guided: !!plan,
      cli: {
        ok: cliOk, binaries, installCommand: plan ? installCommand(plan) : availability?.command ?? "",
        canManagedInstall: !!plan?.packages.length && process.platform !== "win32", canTerminalInstall: !!plan?.packages.length,
        ...(cached.installing && { installing: true }),
        ...(cached.cli?.error && { error: cached.cli.error }),
      },
      auth: {
        state, loginCommand: plan ? loginCommand(plan) : "", checkedAt: cached.auth?.checkedAt ?? null,
        ...(cached.auth?.detail && { detail: cached.auth.detail }), ...(cached.auth?.error && { error: cached.auth.error }),
      },
      probe: {
        ok: cached.probe?.ok ?? false, checkedAt: cached.probe?.checkedAt ?? null,
        modelCount: cached.probe?.modelCount ?? availability?.models.length ?? 0,
        version: cached.probe?.version ?? availability?.version ?? null, ...(cached.probe?.error && { error: cached.probe.error }),
      },
      nextStep,
    };
  }

  /**
   * The step a turn on this driver must wait for: a missing CLI, or a guided agent that needs a
   * login. Step 3 only gates the model picker. Unknown state never blocks.
   */
  blockedStep(driverId: string): DriverSetupStep | null {
    const driver = this.options.drivers.get(driverId);
    const availability = this.options.drivers.availability(driverId);
    if (!driver || !availability) return null;
    const status = this.status(driver, availability);
    if (status?.nextStep === 1) return 1;
    if (status?.nextStep === 2 && status.guided) return 2;
    return null;
  }

  private driver(id: string): AgentDriver {
    const driver = this.options.drivers.get(id);
    if (!driver || driver.kind === "direct") throw new HttpError(404, "Fant ikke agenten");
    return driver;
  }

  private guidedPlan(id: string): SetupPlan {
    const plan = this.plan(this.driver(id));
    if (!plan) throw new HttpError(409, "Denne agenten har ikke veiledet oppsett.");
    return plan;
  }

  private cached(id: string): Cached {
    let cached = this.state.get(id);
    if (!cached) this.state.set(id, cached = {});
    return cached;
  }

  private env(): NodeJS.ProcessEnv { return this.options.harness.env(); }

  /** A managed install first (the adapter's prefix, then the binary's own), then PATH. */
  private async locate(plan: SetupPlan, names: readonly string[]): Promise<{ name: string; file: string; source: "managed" | "path" } | undefined> {
    const env = this.env();
    const { home } = this.options.harness;
    for (const name of names) {
      const prefix = managedHarnessPrefix(plan.prefix, home, env.XDG_DATA_HOME ?? "");
      for (const file of [path.join(prefix, "bin", name), managedHarnessFile(name, home, env)]) {
        if (await executable(file)) return { name, file, source: "managed" };
      }
    }
    for (const name of names) {
      const file = await findExecutable(name, env);
      if (file) return { name, file, source: "path" };
    }
  }

  // Each driver runs one setup action at a time; a second request waits for the first.
  private serialized<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.running.get(id) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(() => undefined, () => undefined);
    this.running.set(id, tail);
    void tail.then(() => { if (this.running.get(id) === tail) this.running.delete(id); });
    return result;
  }

  /** Runs the stage and every stage before it, then reports the driver again. */
  probe(id: string, stage: DriverSetupStage = "ready"): Promise<void> {
    const driver = this.driver(id);
    return this.serialized(id, async () => {
      try {
        await this.runStages(driver, stage);
      } finally {
        await this.options.drivers.refresh(id).catch(() => undefined);
        this.options.changed(id);
      }
    });
  }

  /** Discovers external CLIs and checks auth without opening a login or starting an agent session. */
  async autoDetectAll({ concurrency = 4 }: { concurrency?: number } = {}): Promise<AutoDetectResult> {
    const { drivers } = this.options;
    const { signal } = this.shutdown;
    signal.throwIfAborted();
    await drivers.discoverAll({ force: true });
    signal.throwIfAborted();

    const external = drivers.list().filter(({ kind }) => kind !== "direct");
    const entries = external.entries();
    const statuses: Array<DriverSetupStatus | undefined> = [];
    const worker = async () => {
      for (const [index, driver] of entries) {
        signal.throwIfAborted();
        await this.serialized(driver.id, async () => {
          signal.throwIfAborted();
          const found = drivers.availability(driver.id);
          if (!found || drivers.get(driver.id) !== driver) return;
          await this.runStages(driver, "auth", found);
          signal.throwIfAborted();
          if (drivers.get(driver.id) === driver) statuses[index] = this.status(driver, drivers.availability(driver.id));
        });
      }
    };
    const limit = Number.isFinite(concurrency) ? Math.max(1, Math.floor(concurrency)) : 4;
    await Promise.all(Array.from({ length: Math.min(limit, external.length) }, worker));

    const result: AutoDetectResult = { detectedIds: [], readyIds: [], needsAuthIds: [], missingIds: [] };
    for (const [index, { id }] of external.entries()) {
      const status = statuses[index];
      if (!status?.cli.ok) {
        result.missingIds.push(id);
        continue;
      }
      result.detectedIds.push(id);
      if (readyAuth(status.auth.state)) result.readyIds.push(id);
      else if (status.auth.state === "needs-auth") result.needsAuthIds.push(id);
    }
    return result;
  }

  private async runStages(driver: AgentDriver, stage: DriverSetupStage, discovered?: DriverAvailability): Promise<void> {
    const plan = this.plan(driver);
    const cached = this.cached(driver.id);
    const signal = (ms: number) => AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(ms)]);
    if (discovered && driver.kind === "pi") {
      // Pi's offline discovery already probes the configured command and lists its models.
      cached.cli = undefined;
    } else if (plan) {
      cached.cli = await this.checkCli(plan, signal(CLI_TIMEOUT_MS));
      if (!cached.cli.ok) return;
      if (plan.acpFlag && legacyCapable(driver)) driver.useLegacyArgs(await this.legacyFlag(plan, signal(CLI_TIMEOUT_MS)));
    } else if (!discovered) {
      const found = await this.options.drivers.refresh(driver.id);
      if (!found?.installed) return;
    }
    if (stage === "cli" || discovered?.installed === false) return;
    if (discovered) this.shutdown.signal.throwIfAborted();

    if (plan) {
      cached.auth = await this.checkAuth(plan, driver, signal(AUTH_TIMEOUT_MS), discovered);
      if (cached.auth.state === "needs-auth") return;
      if (!discovered || readyAuth(cached.auth.state)) {
        driver.clearAuthState?.();
        if (discovered?.authState === "needs-auth" && driver.clearAuthState) await this.options.drivers.refresh(driver.id);
      }
    } else if (this.options.drivers.availability(driver.id)?.authState === "needs-auth") return;
    if (stage === "auth") return;

    const verified = driver.verify
      ? await driver.verify(signal(READY_TIMEOUT_MS)).catch((error: Error) => ({ ok: false, modelCount: 0, error: updateError(error) } as const))
      : await this.options.drivers.refresh(driver.id).then((found) => ({
          ok: !!found?.installed && found.authState === "ready", modelCount: found?.models.length ?? 0, version: found?.version ?? null,
          ...(found?.authState === "needs-auth" && { needsAuth: true }),
        }));
    let modelCount = verified.modelCount;
    if (verified.ok && !modelCount && plan?.modelList) modelCount = await this.listModels(plan, signal(CLI_TIMEOUT_MS));
    if ("needsAuth" in verified && verified.needsAuth) {
      cached.auth = { state: "needs-auth", checkedAt: Date.now() };
    }
    cached.probe = {
      ok: verified.ok, modelCount, checkedAt: Date.now(),
      ...("version" in verified && { version: verified.version ?? null }),
      ...("error" in verified && verified.error && { error: verified.error }),
    };
  }

  private async checkCli(plan: SetupPlan, signal: AbortSignal): Promise<NonNullable<Cached["cli"]>> {
    const binaries: DriverSetupBinary[] = [];
    for (const names of [plan.cli, ...plan.adapter ? [plan.adapter] : []]) {
      const found = await this.locate(plan, names);
      if (!found) {
        binaries.push({ name: names[0], installed: false, version: null });
        continue;
      }
      // Only the CLI's version is read here; the adapter reports its own version when it starts.
      let version: string | null = null;
      if (names === plan.cli) {
        const result = await capture(found.file, ["--version"], { cwd: this.options.harness.home, env: this.withManagedPath(plan), signal, timeoutMs: CLI_TIMEOUT_MS })
          .catch(() => undefined);
        version = result?.code === 0 ? VERSION.exec(result.output)?.[1] ?? null : null;
      }
      binaries.push({ name: found.name, installed: true, version, source: found.source });
    }
    const ok = binaries.every(({ installed }) => installed);
    return { ok, binaries, checkedAt: Date.now(), ...(!ok && { error: sourceText("CLI-en ble ikke funnet.") }) };
  }

  private async legacyFlag(plan: SetupPlan, signal: AbortSignal): Promise<boolean> {
    const cli = await this.locate(plan, plan.cli);
    if (!cli || !plan.acpFlag) return false;
    const help = await capture(cli.file, ["--help"], { cwd: this.options.harness.home, env: this.withManagedPath(plan), signal, timeoutMs: CLI_TIMEOUT_MS })
      .catch(() => undefined);
    const flag = (name: string) => new RegExp(`(?:^|\\s)${name.replace(/-/g, "\\-")}(?=[\\s,=]|$)`, "m").test(help?.output ?? "");
    return !flag(plan.acpFlag.current) && flag(plan.acpFlag.legacy);
  }

  // A managed install keeps its CLI next to the adapter; logins and checks must find that one.
  private withManagedPath(plan: SetupPlan): NodeJS.ProcessEnv {
    const env = this.env();
    const bin = path.join(managedHarnessPrefix(plan.prefix, this.options.harness.home, env.XDG_DATA_HOME ?? ""), "bin");
    return { ...env, PATH: [bin, env.PATH].filter(Boolean).join(path.delimiter) };
  }

  private async checkAuth(plan: SetupPlan, driver: AgentDriver, signal: AbortSignal, discovered?: DriverAvailability): Promise<NonNullable<Cached["auth"]>> {
    const checkedAt = Date.now();
    const unknown = (error = sourceText("Kunne ikke lese innloggingsstatus.")) => ({ state: "unknown" as const, error, checkedAt });
    if (plan.auth === "gemini") return { ...await this.geminiAuth(), checkedAt };
    if (plan.auth === "discovery") {
      const found = discovered ?? await this.options.drivers.refresh(driver.id);
      if (found?.authState === "ready") return { state: "authenticated", checkedAt };
      if (found?.authState === "needs-auth") return { state: "needs-auth", checkedAt };
      return unknown();
    }
    const cli = await this.locate(plan, plan.cli);
    if (!cli) return unknown(sourceText("CLI-en ble ikke funnet."));
    const options = { cwd: this.options.harness.home, env: this.withManagedPath(plan), signal, timeoutMs: AUTH_TIMEOUT_MS };
    let result: { code: number | null; output: string };
    try {
      result = await capture(cli.file, AUTH_ARGS[plan.auth], options);
      if (plan.auth === "copilot") {
        if (SIGNED_OUT.test(result.output)) return { state: "needs-auth", checkedAt };
        if (result.code === 0 && SIGNED_IN.test(result.output)) return { state: "authenticated", checkedAt };
        const gh = await findExecutable("gh", this.env());
        if (!gh) return unknown();
        const status = await capture(gh, ["auth", "status"], { ...options, env: { ...options.env, GH_PROMPT_DISABLED: "1" } });
        if (SIGNED_OUT.test(status.output)) return { state: "needs-auth", checkedAt };
        if (status.code === 0) return { state: "authenticated", checkedAt };
        return unknown();
      }
    } catch (error) {
      if (this.shutdown.signal.aborted) throw error;
      return unknown((error as Error).name === "TimeoutError" ? sourceText("Tidsavbrudd") : undefined);
    }
    const { code, output } = result;
    if (plan.auth === "claude") {
      // Only the status fields are read: the JSON can also hold the account's e-mail address.
      let status: Record<string, unknown> = {};
      try { status = JSON.parse(output.slice(output.indexOf("{"))) ?? {}; } catch { /* plain text */ }
      const method = typeof status.authMethod === "string" && /^[\w.-]{1,40}$/.test(status.authMethod) ? status.authMethod : undefined;
      if (status.loggedIn === true || (status.loggedIn === undefined && code === 0)) return { state: "authenticated", checkedAt, ...(method && { detail: method }) };
      if (status.loggedIn === false || code === 1) return { state: "needs-auth", checkedAt };
      return unknown();
    }
    if (plan.auth === "codex") {
      if (code === 0) return { state: "authenticated", checkedAt, ...(/api key/i.test(output) ? { detail: sourceText("API-nøkkel") } : /chatgpt/i.test(output) ? { detail: "ChatGPT" } : {}) };
      if (code === 1) return { state: "needs-auth", checkedAt };
      return unknown();
    }
    if (plan.auth === "cursor" || plan.auth === "kiro") {
      if (code === 1 || SIGNED_OUT.test(output)) return { state: "needs-auth", checkedAt };
      if (code === 0 && (plan.auth === "kiro" || SIGNED_IN.test(output))) return { state: "authenticated", checkedAt };
      return unknown();
    }
    if (code !== 0) return unknown();
    const credentials = /(\d+)\s+credentials?\b/i.exec(output);
    if (credentials && Number(credentials[1]) > 0) return { state: "authenticated", checkedAt };
    if (/environment/i.test(output)) return { state: "configured", checkedAt };
    return { state: "needs-auth", checkedAt };
  }

  // Read-only: Gemini keeps its choice and its OAuth token under ~/.gemini. The token is never read.
  private async geminiAuth(): Promise<{ state: DriverSetupAuthState; detail?: string }> {
    const env = this.env();
    const dir = path.join(env.GEMINI_CLI_HOME || env.HOME || this.options.harness.home, ".gemini");
    let selected: string | undefined;
    try {
      const settings = JSON.parse(await readFile(path.join(dir, "settings.json"), "utf8"));
      const type = settings?.security?.auth?.selectedType ?? settings?.selectedAuthType;
      if (typeof type === "string" && /^[\w-]{1,40}$/.test(type)) selected = type;
    } catch { /* not configured */ }
    const oauth = await access(path.join(dir, "oauth_creds.json")).then(() => true, () => false);
    if (oauth && (!selected || selected.startsWith("oauth"))) return { state: "authenticated", detail: "Google" };
    if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || (env.GOOGLE_GENAI_USE_VERTEXAI && env.GOOGLE_CLOUD_PROJECT)) {
      return { state: "configured", detail: env.GOOGLE_GENAI_USE_VERTEXAI ? "Vertex AI" : sourceText("API-nøkkel") };
    }
    if (selected && !selected.startsWith("oauth")) return { state: "configured", detail: selected };
    return { state: "needs-auth" };
  }

  private async listModels(plan: SetupPlan, signal: AbortSignal): Promise<number> {
    const cli = await this.locate(plan, plan.cli);
    if (!cli || !plan.modelList) return 0;
    try {
      const { code, output } = await capture(cli.file, plan.modelList, { cwd: this.options.harness.home, env: this.withManagedPath(plan), signal, timeoutMs: CLI_TIMEOUT_MS });
      if (code !== 0) return 0;
      const parsed = JSON.parse(output.slice(Math.max(0, output.search(/[[{]/))));
      const models = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
      return models.length;
    } catch {
      return 0;
    }
  }

  /** Step 1: the fixed npm plan, into the app's own prefix for this harness. */
  install(id: string): Promise<{ ok: boolean; logs: string[]; error?: string }> {
    const plan = this.guidedPlan(id);
    if (!plan.packages.length) throw new HttpError(409, "Installer i terminal i stedet.");
    if (this.options.drivers.activeRunsForDriver(id) > 0) throw new HttpError(409, "Agenten har en aktiv kjøring.");
    if (this.options.updating?.(id) || this.isInstalling(id)) throw new HttpError(409, "Agenten oppdateres nå. Prøv igjen når oppdateringen er ferdig.");
    const cached = this.cached(id);
    cached.installing = true;
    this.options.changed(id);
    return this.serialized(id, async () => {
      const logs: string[] = [];
      let error: string | undefined;
      try {
        if (process.platform === "win32") throw new Error(sourceText("Installer i terminal i stedet."));
        const env = this.env();
        const npm = await findExecutable("npm", env);
        if (!npm) throw new Error(sourceText("npm ble ikke funnet. Installer i terminal i stedet."));
        const prefix = managedHarnessPrefix(plan.prefix, this.options.harness.home, env.XDG_DATA_HOME ?? "");
        await mkdir(prefix, { recursive: true, mode: 0o700 });
        const registry = releaseSource(this.options.registryUrl ?? (process.env.AGENTIC_NPM_REGISTRY_URL || "https://registry.npmjs.org/"));
        await runHarnessCommand(npm, [
          "install", "--global", "--prefix", prefix, "--cache", path.join(prefix, "cache"), "--registry", registry.href,
          "--userconfig", path.join(prefix, "user.npmrc"), "--globalconfig", path.join(prefix, "global.npmrc"),
          "--no-audit", "--no-fund", "--fetch-retries=0", ...plan.npmFlags ?? [], ...plan.packages.map((name) => name + "@latest"),
        ], {
          cwd: prefix, env, signal: AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(INSTALL_TIMEOUT_MS)]),
          onLog: (line) => { logs.push(line.slice(0, 2000)); if (logs.length > LOG_LINES) logs.shift(); },
          secrets: this.options.harness.secrets?.(),
        });
      } catch (failure) {
        error = updateError(failure);
      } finally {
        cached.installing = undefined;
      }
      await this.options.drivers.closeIdleSessions(id).catch(() => false);
      await this.options.drivers.refresh(id).catch(() => undefined);
      await this.runStages(this.driver(id), "cli").catch(() => undefined);
      if (error) cached.cli = { ok: false, binaries: cached.cli?.binaries ?? [], error, checkedAt: Date.now() };
      await this.options.drivers.refresh(id).catch(() => undefined);
      this.options.changed(id);
      return { ok: !error, logs, ...(error && { error }) };
    });
  }

  /**
   * A private terminal for the login or the install command, in the home folder. It belongs to no
   * project: project terminals, the server list and other observers never see it.
   */
  async terminal(id: string, action: "login" | "install"): Promise<{ terminalId: string; projectId: string }> {
    const plan = this.guidedPlan(id);
    const terminals = this.options.terminals;
    if (!terminals) throw new HttpError(503, "Terminalen er ikke tilgjengelig.");
    let file: string | undefined;
    let args: string[];
    if (action === "login") {
      const names = plan.login[0] === plan.cli[0] ? plan.cli : [plan.login[0]];
      file = (await this.locate(plan, names))?.file;
      if (!file) throw new HttpError(409, "Installer CLI-en først.");
      args = plan.login.slice(1);
    } else {
      if (!plan.packages.length) throw new HttpError(409, "Installer i terminal i stedet.");
      file = await findExecutable("npm", this.env());
      if (!file) throw new HttpError(409, "npm ble ikke funnet.");
      args = ["install", "-g", ...plan.npmFlags ?? [], ...plan.packages];
    }
    const env = this.withManagedPath(plan);
    return terminals.openSetup({
      key: id, title: [path.basename(file), ...args].join(" "), file, args, cwd: this.options.harness.home,
      extraEnv: { PATH: env.PATH ?? "" },
    });
  }

  /** Step 3: a passing test (fresh or run now) activates the agent for the model picker. */
  async activate(id: string): Promise<void> {
    const driver = this.driver(id);
    const probe = this.state.get(id)?.probe;
    if (!probe?.ok || Date.now() - probe.checkedAt > FRESH_PROBE_MS) await this.probe(id, "ready");
    const status = this.status(driver, this.options.drivers.availability(id));
    const passed = this.state.get(id)?.probe?.ok === true;
    if (!status || status.nextStep === 1 || status.nextStep === 2 || !passed) {
      const nextStep = status?.nextStep === 1 || status?.nextStep === 2 ? status.nextStep : 3;
      throw new HttpError(409, "Agenten er ikke klar ennå.", { nextStep, setup: status });
    }
  }

  close(): void { this.shutdown.abort(); }
}
