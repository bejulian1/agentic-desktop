import { buildUsageMeterReport } from "../drivers/usage-meter.ts";
import { HttpError } from "../errors.ts";
import type { ApiDeps, RouteHandler } from "./api.ts";

type Route = (method: string, spec: string, handler: RouteHandler) => void;

export function acpUsageRoutes(route: Route, { store, drivers, acpSessions }: Pick<ApiDeps, "store" | "drivers" | "acpSessions">): void {
  route("GET", "/api/acp/usage-meter", ({ query }) => {
    const range = query.get("range") ?? "7d";
    if (range !== "24h" && range !== "7d" && range !== "30d" && range !== "all") {
      throw new HttpError(400, "Ugyldig periode");
    }
    return buildUsageMeterReport({ store, drivers, acpSessions, range, now: Date.now() });
  });
}
