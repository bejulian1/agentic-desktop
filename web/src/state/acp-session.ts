import { createSignal } from "solid-js";
import type { AcpSessionState, DriverFailure } from "../../../shared/protocol";
import { ApiError, get } from "../lib/api";
import { on } from "../lib/socket";

const pendingLoads = new Map<string, symbol>();
const [sessions, setSessions] = createSignal<Record<string, AcpSessionState>>({});
const [failures, setFailures] = createSignal<Record<string, DriverFailure>>({});

export function acpSession(threadId: string | null | undefined): AcpSessionState | undefined {
  return threadId ? sessions()[threadId] : undefined;
}

export function setAcpSession(state: AcpSessionState): void {
  pendingLoads.delete(state.threadId);
  setSessions((current) => (current[state.threadId]?.updatedAt ?? -Infinity) > state.updatedAt
    ? current : { ...current, [state.threadId]: state });
}

export function clearAcpSession(threadId: string): void {
  pendingLoads.delete(threadId);
  setSessions((current) => {
    if (!(threadId in current)) return current;
    const next = { ...current };
    delete next[threadId];
    return next;
  });
}

export function lastFailure(threadId: string | null | undefined): DriverFailure | undefined {
  return threadId ? failures()[threadId] : undefined;
}

export function setLastFailure(threadId: string, failure: DriverFailure | undefined): void {
  setFailures((current) => {
    if (!failure) {
      if (!(threadId in current)) return current;
      const next = { ...current };
      delete next[threadId];
      return next;
    }
    return { ...current, [threadId]: failure };
  });
}

export async function loadAcpSession(threadId: string): Promise<AcpSessionState | undefined> {
  const request = Symbol();
  pendingLoads.set(threadId, request);
  try {
    const state = await get<AcpSessionState>(`/api/threads/${encodeURIComponent(threadId)}/acp-session`);
    if (pendingLoads.get(threadId) === request) setAcpSession(state);
    return acpSession(threadId);
  } catch (error) {
    if (pendingLoads.get(threadId) === request && error instanceof ApiError && error.status === 404) clearAcpSession(threadId);
    return undefined;
  } finally {
    if (pendingLoads.get(threadId) === request) pendingLoads.delete(threadId);
  }
}

let wired = false;
export function wireAcpSession(): void {
  if (wired) return;
  wired = true;
  on("acp.session", ({ state }) => setAcpSession(state));
  on("thread.deleted", ({ threadId }) => clearAcpSession(threadId));
  on("acp.session.closed", ({ threadId }) => clearAcpSession(threadId));
}

const [dismissedFailures, setDismissedFailures] = createSignal<ReadonlySet<string>>(new Set());

export function dismissFailure(key: string): void {
  setDismissedFailures((current) => current.has(key) ? current : new Set(current).add(key));
}

export function isFailureDismissed(key: string): boolean {
  return dismissedFailures().has(key);
}
