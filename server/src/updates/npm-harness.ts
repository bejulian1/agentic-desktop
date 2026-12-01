import { mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { sourceText } from "../../../shared/i18n.ts";
import { compareSemver } from "./app-release.ts";
import {
  executable, findExecutable, probeVersion, releaseJson, releaseSource, runHarnessCommand, versionTag, type HarnessEnvironment,
} from "./harness-process.ts";
import { updateError, type UpdateProvider } from "./registry.ts";

export interface NpmHarness {
  id: string;
  name: string;
  kind: "acp" | "pi";
  packageName: string;
  /** Names the package was published under before; an install under one of them is updated to packageName. */
  formerPackageNames?: string[];
  binary: string;
  /** Binaries of the former packages. A PATH install under one of them is found and replaced by `binary`. */
  formerBinaries?: string[];
}

export function managedHarnessPrefix(binary: string, home: string, xdgDataHome = process.env.XDG_DATA_HOME): string {
  const data = xdgDataHome && path.isAbsolute(xdgDataHome) ? xdgDataHome : path.join(home, ".local", "share");
  return path.join(data, "agentic-desktop", "harnesses", binary);
}

/** The executable an update installed under the app's own prefix, if any. */
export function managedHarnessFile(binary: string, home: string, env: NodeJS.ProcessEnv): string {
  return path.join(managedHarnessPrefix(binary, home, env.XDG_DATA_HOME ?? ""), "bin", binary);
}

/**
 * The app's managed installs win over PATH, so the harness an update installed is the one that runs.
 * Drivers resolve their executables the same way. Earlier names are preferred within each location.
 */
export async function findNpmHarness(binaries: string | readonly string[], home: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const names = typeof binaries === "string" ? [binaries] : binaries;
  for (const name of names) {
    const managed = await executable(managedHarnessFile(name, home, env));
    if (managed) return managed;
  }
  for (const name of names) {
    const found = await findExecutable(name, env);
    if (found) return found;
  }
}

export class NpmHarnessUpdateProvider implements UpdateProvider {
  readonly id: string;
  readonly kind: NpmHarness["kind"];
  readonly name: string;
  readonly driverId: string;
  readonly canAutoUpdate = false;
  private harness: NpmHarness;
  private context: HarnessEnvironment;
  private registryUrl: string;

  constructor(
    harness: NpmHarness,
    context: HarnessEnvironment,
    registryUrl = process.env.AGENTIC_NPM_REGISTRY_URL || "https://registry.npmjs.org/",
  ) {
    this.harness = harness;
    this.context = context;
    this.registryUrl = registryUrl;
    this.id = this.driverId = harness.id;
    this.kind = harness.kind;
    this.name = harness.name;
  }

  private prefix(env: NodeJS.ProcessEnv): string {
    return managedHarnessPrefix(this.harness.binary, this.context.home, env.XDG_DATA_HOME ?? "");
  }

  private get binaries(): string[] {
    return [this.harness.binary, ...this.harness.formerBinaries ?? []];
  }

  private async installed(file: string, signal: AbortSignal): Promise<string> {
    // npm shims typically link into the package. Its manifest reports the adapter's
    // version even when --version is unsupported or reports the underlying CLI.
    const resolved = await realpath(file);
    for (let dir = path.dirname(resolved); dir.includes(path.sep + "node_modules" + path.sep); dir = path.dirname(dir)) {
      signal.throwIfAborted();
      try {
        const manifest = JSON.parse(await readFile(path.join(dir, "package.json"), { encoding: "utf8", signal }));
        if ([this.harness.packageName, ...this.harness.formerPackageNames ?? []].includes(manifest?.name)) return versionTag(manifest.version);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return probeVersion(file, this.context, signal);
  }

  async detectInstalled(signal: AbortSignal) {
    const env = this.context.env();
    const file = await findNpmHarness(this.binaries, this.context.home, env);
    if (!file) return { installedVersion: null, canAutoUpdate: false };
    const installedVersion = await this.installed(file, signal);
    const canAutoUpdate = process.platform !== "win32" && !!await findExecutable("npm", env);
    return { installedVersion, canAutoUpdate };
  }

  async check(signal: AbortSignal) {
    const installed = await this.detectInstalled(signal);
    const unavailable = { ...installed, latestVersion: null, updateAvailable: false };
    if (!installed.installedVersion) return unavailable;
    try {
      const source = releaseSource(this.registryUrl);
      const packageName = this.harness.packageName.replace("/", "%2f");
      const result = await releaseJson(new URL(packageName + "/latest", source), signal, "application/json") as { version?: unknown } | null;
      const latestVersion = versionTag(result?.version);
      return { ...installed, latestVersion, updateAvailable: compareSemver(latestVersion, installed.installedVersion) > 0 };
    } catch (error) {
      return { ...unavailable, error: updateError(error) };
    }
  }

  async update(onLog: (line: string) => void, signal: AbortSignal): Promise<string> {
    const env = this.context.env();
    const npm = await findExecutable("npm", env);
    if (process.platform === "win32" || !npm || !await findNpmHarness(this.binaries, this.context.home, env)) {
      throw new Error(sourceText("Oppdateringskilden krever manuell installasjon"));
    }
    signal.throwIfAborted();
    // Each harness has its own npm prefix and cache. Concurrent installs never
    // share node_modules, and no existing PATH install is overwritten.
    const prefix = this.prefix(env);
    const registry = releaseSource(this.registryUrl);
    await mkdir(prefix, { recursive: true, mode: 0o700 });
    await runHarnessCommand(npm, [
      "install", "--global", "--prefix", prefix, "--cache", path.join(prefix, "cache"),
      "--registry", registry.href, "--userconfig", path.join(prefix, "user.npmrc"), "--globalconfig", path.join(prefix, "global.npmrc"),
      "--no-audit", "--no-fund", "--fetch-retries=0", this.harness.packageName + "@latest",
    ], { cwd: prefix, env, signal, onLog, secrets: this.context.secrets?.() });
    const file = await executable(path.join(prefix, "bin", this.harness.binary));
    if (!file) throw new Error(sourceText("Kunne ikke lese installert versjon."));
    return this.installed(file, signal);
  }
}
