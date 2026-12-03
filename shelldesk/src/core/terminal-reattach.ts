/** Finding and resuming the backend sessions that outlived a closed window. */

import type { ActiveConnection, ConnectionProfile } from "../types/connection.ts";
import type { SessionId, TerminalSession } from "../types/terminal.ts";

/** Where a profile leads. Editing it keeps the id, so the id alone says nothing about this. */
export function targetIdentity(profile: ConnectionProfile): string {
  if (profile.type === "ssh") return JSON.stringify(["ssh", profile.host, profile.port, profile.username]);
  if (profile.type === "docker") return JSON.stringify(["docker", profile.endpoint, profile.contextName?.trim() ?? ""]);
  return JSON.stringify([profile.type]);
}

/**
 * A workspace shows one terminal: the newest live session of its connection.
 * Every other session it owns is unreachable and must be closed. Without a
 * connection (disconnect), that is all of them.
 */
export function pickSessions(
  sessions: TerminalSession[],
  target: { workspaceId: string; connection?: Pick<ActiveConnection, "type" | "profile"> & { meta?: Record<string, string> } },
): { attach: TerminalSession | undefined; close: SessionId[] } {
  const owned = sessions.filter((session) => session.workspaceId === target.workspaceId);
  let attach: TerminalSession | undefined;
  const { connection } = target;
  for (const session of owned) {
    if (!connection) break;
    if (session.connectionType !== connection.type || session.profile.id !== connection.profile.id) continue;
    if (targetIdentity(session.profile) !== targetIdentity(connection.profile)) continue;
    const containerId = connection.meta?.containerId;
    if (containerId && session.containerTarget !== containerId) continue;
    if (!attach || session.createdAt >= attach.createdAt) attach = session;
  }
  return { attach, close: owned.filter((session) => session !== attach).map((session) => session.id) };
}

/**
 * Live events can overtake the reply that says which session to show and how
 * much of its output the scrollback already holds. Hold them until `bind`.
 */
export function createSessionFeed<T>(deliver: (value: T) => void) {
  let held: Array<{ sessionId: SessionId; value: T; seq?: number }> | null = [];
  let bound: SessionId = "";
  let shown = 0;

  function receive(sessionId: SessionId, value: T, seq?: number): void {
    if (held) held.push({ sessionId, value, seq });
    else if (sessionId === bound && (seq === undefined || seq > shown)) deliver(value);
  }

  return {
    receive,
    /** `afterSeq` is the last output chunk already on screen. An empty id drops everything. */
    bind(sessionId: SessionId, afterSeq: number): void {
      const waiting = held ?? [];
      held = null;
      bound = sessionId;
      shown = afterSeq;
      for (const event of waiting) receive(event.sessionId, event.value, event.seq);
    },
  };
}
