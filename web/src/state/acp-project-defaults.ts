// The agent and model a new ACP thread in a project starts with. Kept free of app state so it can be
// tested on its own; workspace-kind.ts feeds it the agents that can take a turn right now.
import type { DriverListing, Project } from "../../../shared/protocol.ts";

export interface ExternalSelection {
  engineId: string;
  modelId: string | null;
}

/**
 * The project's own agent when it is usable (set up, activated and ready), with its model when the
 * agent still lists it (or lists no models yet). Otherwise the fallback: the last agent chosen, or
 * the first ready one.
 */
export function projectExternalDefault(
  project: Pick<Project, "defaultAcpEngineId" | "defaultAcpModelId"> | null | undefined,
  usable: readonly Pick<DriverListing, "id" | "availability">[],
  fallback: ExternalSelection | undefined,
): ExternalSelection | undefined {
  const engineId = project?.defaultAcpEngineId;
  const driver = engineId ? usable.find((item) => item.id === engineId) : undefined;
  if (!engineId || !driver) return fallback;
  const wanted = project?.defaultAcpModelId ?? null;
  const models = driver.availability?.models ?? [];
  const modelId = wanted && (!models.length || models.some((model) => model.id === wanted)) ? wanted : null;
  return { engineId, modelId };
}
