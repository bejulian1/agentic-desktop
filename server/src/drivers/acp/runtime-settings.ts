import type { AcpDriverOverride, Settings } from "../../../../shared/protocol.ts";

export interface ExternalRuntimeSettings {
  override: AcpDriverOverride;
  autoResume: boolean;
  forwardMcp: boolean;
  processKey: string;
}

/** Snapshot once per turn so a settings edit never changes an active process or permission policy. */
export function externalRuntimeSettings(settings: Settings | undefined, driverId: string): ExternalRuntimeSettings {
  const stored = settings?.acpDriverOverrides;
  const source = stored && Object.hasOwn(stored, driverId) ? stored[driverId] : {};
  const override: AcpDriverOverride = { ...source,
    ...(source.extraArgs && { extraArgs: [...source.extraArgs] }),
    ...(source.extraEnv && { extraEnv: { ...source.extraEnv } }),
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
