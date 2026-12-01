import { constants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { sourceText } from "../../../shared/i18n.ts";
import { compareSemver } from "./app-release.ts";
import {
  executable, findExecutable, probeVersion, releaseJson, releaseSource, runHarnessCommand, versionTag, type HarnessEnvironment,
} from "./harness-process.ts";
import { updateError, type UpdateProvider } from "./registry.ts";

export class BinaryHarnessUpdateProvider implements UpdateProvider {
  readonly id = "acp:opencode";
  readonly kind = "acp";
  readonly name = "OpenCode";
  readonly driverId = this.id;
  readonly canAutoUpdate = false;
  private context: HarnessEnvironment;
  private apiBase: string;

  constructor(
    context: HarnessEnvironment,
    apiBase = process.env.AGENTIC_HARNESS_GITHUB_API_URL || "https://api.github.com/",
  ) {
    this.context = context;
    this.apiBase = apiBase;
  }

  private async find(env: NodeJS.ProcessEnv) {
    return await findExecutable("opencode", env) ?? executable(path.join(this.context.home, ".opencode", "bin", "opencode"));
  }

  private async canUpgrade(file: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    if (process.platform !== "linux" && process.platform !== "darwin") return false;
    // OpenCode's official install script installs here by default. Package manager
    // installs and arbitrary binaries on PATH are shown as manual updates.
    const dir = path.join(this.context.home, ".opencode", "bin");
    if (file !== path.join(dir, "opencode") || env.OPENCODE_INSTALL_DIR || env.XDG_BIN_DIR) return false;
    try {
      const home = await realpath(this.context.home);
      if (await realpath(dir) !== path.join(home, ".opencode", "bin")) return false;
      const info = await lstat(file);
      if (!info.isFile() || info.uid !== process.getuid?.()) return false;
      await access(dir, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  async detectInstalled(signal: AbortSignal) {
    const env = this.context.env();
    const file = await this.find(env);
    if (!file) return { installedVersion: null, canAutoUpdate: false };
    const installedVersion = await probeVersion(file, this.context, signal);
    const canAutoUpdate = await this.canUpgrade(file, env);
    return { installedVersion, canAutoUpdate };
  }

  async check(signal: AbortSignal) {
    const installed = await this.detectInstalled(signal);
    const unavailable = { ...installed, latestVersion: null, updateAvailable: false };
    if (!installed.installedVersion) return unavailable;
    try {
      const url = new URL("repos/anomalyco/opencode/releases/latest", releaseSource(this.apiBase));
      const release = await releaseJson(url, signal, "application/vnd.github+json") as {
        tag_name?: unknown; draft?: boolean; prerelease?: boolean;
      } | null;
      const latestVersion = versionTag(release?.draft || release?.prerelease ? undefined : release?.tag_name);
      return {
        ...installed, latestVersion, updateAvailable: compareSemver(latestVersion, installed.installedVersion) > 0,
        releaseUrl: "https://github.com/anomalyco/opencode/releases",
      };
    } catch (error) {
      return { ...unavailable, error: updateError(error) };
    }
  }

  async update(onLog: (line: string) => void, signal: AbortSignal): Promise<string> {
    const env = this.context.env();
    const file = await this.find(env);
    if (!file || !await this.canUpgrade(file, env)) throw new Error(sourceText("Oppdateringskilden krever manuell installasjon"));
    await runHarnessCommand(file, ["upgrade", "--method", "curl"], {
      cwd: this.context.home, env: { ...env, HOME: this.context.home }, signal, onLog, secrets: this.context.secrets?.(),
    });
    return probeVersion(file, this.context, signal);
  }
}
