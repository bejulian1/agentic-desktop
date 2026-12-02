import type { AcpDriverOverride, Settings } from "../../../../shared/protocol.ts";

export interface ExternalRuntimeSettings {
  override: AcpDriverOverride;
  autoResume: boolean;
  forwardMcp: boolean;
  processKey: string;
}

/** Vendor opt-outs affect new children only; explicit user environment values always win.
 * Claude: code.claude.com/docs/en/monitoring-usage; Gemini: geminicli.com/docs/cli/telemetry;
 * OpenCode: opencode.ai/docs/env (auto-update and tracking, not a universal telemetry guarantee).
 */
export function harnessTelemetryEnvironment(driverId: string): Record<string, string> {
  return { DO_NOT_TRACK: "1",
    ...(driverId === "acp:claude-code" ? { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1" } : {}),
    ...(driverId === "acp:gemini" ? { GEMINI_TELEMETRY_ENABLED: "false" } : {}),
    ...(driverId === "acp:opencode" ? { OPENCODE_DISABLE_AUTOUPDATE: "true" } : {}),
  };
}

/** Snapshot once per turn so a settings edit never changes an active process or permission policy. */
export function externalRuntimeSettings(settings: Settings | undefined, driverId: string): ExternalRuntimeSettings {
  const stored = settings?.acpDriverOverrides;
  const source = stored && Object.hasOwn(stored, driverId) ? stored[driverId] : {};
  const override: AcpDriverOverride = { ...source,
    ...(source.extraArgs && { extraArgs: [...source.extraArgs] }),
    ...((settings?.acpDisableHarnessTelemetry || source.extraEnv) && { extraEnv: {
      ...(settings?.acpDisableHarnessTelemetry ? harnessTelemetryEnvironment(driverId) : {}), ...source.extraEnv,
    } }),
  };
  return {
    override, autoResume: settings?.acpAutoResumeSessions !== false,
    forwardMcp: override.forwardMcp ?? settings?.acpForwardMcpDefault ?? true,
    processKey: JSON.stringify([override.command, override.extraArgs, override.extraEnv]),
  };
}

export function externalIdleTimeout(runtime: ExternalRuntimeSettings, fallbackMs: number): number {
  const minutes = runtime.override.idleTimeoutMin;
  return minutes === undefined ? fallbackMs : Math.max(1, Math.min(120, minutes)) * 60_000;
}
