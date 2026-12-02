import type { AcpToolKind } from "../../../../shared/acp-session.ts";

function grantKey(kind: AcpToolKind, title: string): string | undefined {
  if (kind !== "read" && kind !== "search" && kind !== "edit") return undefined;
  const normalized = title.toLowerCase().trim().replace(/\s+/g, " ");
  if (normalized) return `${kind}:${normalized}`;
}

export class SessionGrants {
  private readonly sessions = new Map<string, Set<string>>();

  canAllow(kind: AcpToolKind, title: string): boolean { return grantKey(kind, title) !== undefined; }

  allow(sessionId: string, kind: AcpToolKind, title: string): boolean {
    const key = grantKey(kind, title);
    if (!key) return false;
    const grants = this.sessions.get(sessionId) ?? new Set<string>();
    grants.add(key);
    this.sessions.set(sessionId, grants);
    return true;
  }

  isAllowed(sessionId: string, kind: AcpToolKind, title: string): boolean {
    const key = grantKey(kind, title);
    return key !== undefined && this.sessions.get(sessionId)?.has(key) === true;
  }

  clear(sessionId: string): void { this.sessions.delete(sessionId); }
  clearAll(): void { this.sessions.clear(); }
}
