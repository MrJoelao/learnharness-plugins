/**
 * Terminal Engine – shared TypeScript types (Task 2).
 * No DOM, no Node APIs — pure data contracts.
 */

import type { ConnectionProfile, ConnectionType } from "./connection.ts";

/** Unique session identifier. */
export type SessionId = string;

export type SessionStatus =
  | "starting"
  | "ready"
  | "closed"
  | "error";

export interface TerminalSession {
  id: SessionId;
  /** The workspace showing this session, so a reopened window can find it again. */
  workspaceId?: string;
  connectionType: ConnectionType;
  profile: ConnectionProfile;
  /**
   * For Docker sessions: the container ID/name the exec is running inside.
   * For SSH sessions: unused initially.
   */
  containerTarget?: string;
  status: SessionStatus;
  cols: number;
  rows: number;
  createdAt: string;
  closedAt?: string;
  errorMessage?: string;
}

/* ------------------------------------------------------------------ */
/* Backend handler I/O shapes                                           */
/* ------------------------------------------------------------------ */

export interface CreateSessionInput {
  connectionType: ConnectionType;
  profileId: string;
  workspaceId?: string;
  /** Docker only: container id or name to exec into. */
  containerId?: string;
  cols?: number;
  rows?: number;
}

export interface CreateSessionResult {
  ok: boolean;
  sessionId?: SessionId;
  error?: string;
}

export interface ResizeSessionInput {
  sessionId: SessionId;
  cols: number;
  rows: number;
}

export interface SendInputInput {
  sessionId: SessionId;
  data: string;
}

export interface CloseSessionInput {
  sessionId: SessionId;
}

export interface CloseConnectionInput {
  profileId: string;
  /** Close only this workspace's sessions; omitted when the profile itself is deleted. */
  workspaceId?: string;
}

export interface GetSessionInput {
  sessionId: SessionId;
}

export interface AttachSessionResult {
  ok: boolean;
  session?: TerminalSession;
  scrollbackBase64?: string;
  /** Sequence number of the last output chunk contained in the scrollback. */
  seq?: number;
  error?: string;
}

export interface ListSessionsResult {
  sessions: TerminalSession[];
}

/* ------------------------------------------------------------------ */
/* Plugin-message event topics (backend → frontend streaming)          */
/* ------------------------------------------------------------------ */

/** Emitted when the backend writes terminal output data. */
export const TOPIC_TERM_DATA = "term-data";
/** Emitted when session status changes (ready, closed, error). */
export const TOPIC_TERM_STATUS = "term-status";

export interface TermDataPayload {
  sessionId: SessionId;
  /** Base64-encoded string; binary-safe across the JSON event channel. */
  data: string;
  /** Position of this chunk in the session's output, starting at 1. */
  seq: number;
}

export interface TermStatusPayload {
  sessionId: SessionId;
  status: SessionStatus;
  errorMessage?: string;
}

/* ------------------------------------------------------------------ */
/* Floating panel states (frontend only, not persisted)                */
/* ------------------------------------------------------------------ */

export type PanelState = "pill" | "expanded" | "minimized" | "fullscreen";
