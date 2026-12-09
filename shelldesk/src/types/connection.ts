/** Connection Manager – internal TypeScript types for ShellDesk. */

export type ConnectionType = "docker" | "ssh" | "local";

export interface DockerProfile {
  type: "docker";
  id: string;
  displayName: string;
  /** Docker endpoint: unix:// on Unix, npipe:// on Windows, or a context name. */
  endpoint: string;
  /** Optional: docker context name (for `docker context use`) */
  contextName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SshProfile {
  type: "ssh";
  id: string;
  displayName: string;
  host: string;
  port: number;
  username: string;
  authMethod: "key" | "password";
  /** Path to private key, e.g. ~/.ssh/id_rsa.  Only relevant when authMethod === "key". */
  keyPath?: string;
  /** Optional initial working directory for the remote shell. */
  initialDirectory?: string;
  /** Stored fingerprint of the host key — used to detect TOFU violations. */
  knownHostFingerprint?: string;
  /** Key type of that fingerprint. Absent in profiles saved before 1.0.1. */
  knownHostKeyType?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LocalShellProfile {
  type: "local";
  id: string;
  displayName: string;
  /** Optional explicit shell executable path (defaults to the OS shell). */
  shellPath?: string;
  /** Optional initial working directory (defaults to the user's home directory). */
  workingDirectory?: string;
  createdAt: string;
  updatedAt: string;
}

export type ConnectionProfile = DockerProfile | SshProfile | LocalShellProfile;

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

export interface ConnectionState {
  profiles: ConnectionProfile[];
  activeProfileId: string | null;
  status: ConnectionStatus;
  errorMessage?: string;
}

/** Passed from the Connection Manager to the Terminal Engine (Task 2). */
export interface ActiveConnection {
  type: ConnectionType;
  profile: ConnectionProfile;
  /** ISO timestamp of when the connection was established. */
  connectedAt: string;
  /**
   * For Docker: may hold the target container ID/name when the user chose one.
   * For SSH: unused initially, reserved for multiplexed channels.
   */
  meta: Record<string, string>;
}

/* ------------------------------------------------------------------ */
/* Backend handler I/O shapes (shared between backend and frontend)    */
/* ------------------------------------------------------------------ */

export interface TestDockerInput {
  endpoint: string;
  contextName?: string;
}

export interface ContainerInfo {
  id: string;
  name: string;
  status: string;
  image: string;
}

export interface TestDockerResult {
  ok: boolean;
  error?: string;
  containers?: ContainerInfo[];
}

export interface TestSshInput {
  host: string;
  port: number;
  username: string;
  authMethod: "key" | "password";
  keyPath?: string;
  /** Session-only plaintext password – never persisted. */
  password?: string;
  /** Previously accepted fingerprint (for TOFU comparison). */
  knownFingerprint?: string;
  knownKeyType?: string;
}

export interface TestSshResult {
  ok: boolean;
  error?: string;
  hostKeyFingerprint?: string;
  hostKeyType?: string;
  /** True when the scan could not obtain what is needed to check the stored key. */
  hostKeyIncomplete?: boolean;
  /** True when the host key differs from the previously stored one. */
  hostKeyChanged?: boolean;
}

export interface SaveProfileInput {
  profile: ConnectionProfile;
}

export interface DeleteProfileInput {
  id: string;
}

export interface SetActiveInput {
  profileId: string;
  /** For SSH password auth: session-only, never stored. */
  password?: string;
  workspaceId?: string;
}

export interface ConnectTemporaryInput {
  profile: ConnectionProfile;
  workspaceId?: string;
  /** SSH password is session-only and must never be persisted. */
  password?: string;
}

export interface ListDockerContainersInput {
  endpoint: string;
  contextName?: string;
}
