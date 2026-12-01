import type { LinkedPr, PrWatch, PrWatchMode } from "../../../shared/protocol";
import { del, patch, post } from "../lib/api";
import { currentPrWatchRevision, updatePrWatchFromResponse } from "./app";

const WATCHES = "/api/github/watches";

export async function savePrWatch(threadId: string, pull: LinkedPr, mode?: PrWatchMode, current?: PrWatch): Promise<PrWatch> {
  const revision = currentPrWatchRevision();
  const watch = current
    ? await patch<PrWatch>(`${WATCHES}/${encodeURIComponent(current.id)}`, { mode, status: "active" })
    : await post<PrWatch>(WATCHES, { threadId, repo: pull.repo, number: pull.number, mode });
  updatePrWatchFromResponse(revision, watch.id, watch);
  return watch;
}

export async function removePrWatch(watch: PrWatch): Promise<void> {
  const revision = currentPrWatchRevision();
  await del(`${WATCHES}/${encodeURIComponent(watch.id)}`);
  updatePrWatchFromResponse(revision, watch.id);
}
