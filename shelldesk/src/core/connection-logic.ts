/**
 * Connection Manager – pure validation and storage helpers.
 * No DOM, no Node APIs, 100% testable.
 */

import type {
  ConnectionProfile,
  DockerProfile,
  LocalShellProfile,
  SshProfile,
  TestDockerInput,
  TestSshInput,
} from "../types/connection.ts";

/* ------------------------------------------------------------------ */
/* ID generation                                                        */
/* ------------------------------------------------------------------ */

export function generateId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/* ------------------------------------------------------------------ */
/* SSH host keys                                                        */
/* ------------------------------------------------------------------ */

/** The connection screen matches this text to reopen the SSH dialog. */
export const HOST_KEY_CHANGED =
  "SSH host key has changed; this may be a machine-in-the-middle attack. Verify the new fingerprint, then press “Connetti” on the profile, run “Verifica connessione” and choose “Accetta nuova chiave e connetti”.";

export type HostPin = Pick<SshProfile, "knownHostFingerprint" | "knownHostKeyType">;
type PinnedTarget = HostPin & Pick<SshProfile, "host" | "port">;

/** The first stored or tested key that belongs to this host and port. */
export function hostPinFor(
  target: Pick<SshProfile, "host" | "port">,
  ...candidates: Array<PinnedTarget | null>
): HostPin {
  const found = candidates.find((candidate) =>
    candidate?.knownHostFingerprint && candidate.host === target.host && candidate.port === target.port);
  return found
    ? { knownHostFingerprint: found.knownHostFingerprint, knownHostKeyType: found.knownHostKeyType }
    : {};
}

/* ------------------------------------------------------------------ */
/* Validation                                                           */
/* ------------------------------------------------------------------ */

export interface ValidationError {
  field: string;
  message: string;
}

/** Rejects values that ssh or docker would read as a command-line option. */
export function optionLikeError(fields: Record<string, string | undefined>): ValidationError | null {
  const field = Object.keys(fields).find((name) => fields[name]?.trim().startsWith("-"));
  return field ? { field, message: `${field} must not start with “-”.` } : null;
}

export function sshOptionLikeError(profile: Partial<TestSshInput>): ValidationError | null {
  const { host, username, keyPath } = profile;
  return optionLikeError({ host, username, keyPath });
}

export function validateDockerEndpoint(endpoint: string, contextName?: string): ValidationError | null {
  if (!endpoint.trim()) return { field: "endpoint", message: "Endpoint is required." };

  const isUnix = endpoint.startsWith("unix://");
  const isNamedPipe = endpoint.startsWith("npipe://");
  const isTcp = endpoint.startsWith("tcp://");

  if (isUnix || isNamedPipe) return null;
  if (isTcp && contextName?.trim()) return null;
  if (isTcp) {
    return {
      field: "contextName",
      message: "Direct Docker TCP is blocked. Configure TLS in a named Docker context and select that context.",
    };
  }
  if (!isUnix && !isNamedPipe && !isTcp) {
    return {
      field: "endpoint",
      message: "Use a unix:// socket, npipe:// endpoint, or a tcp:// endpoint through a named Docker context configured with TLS.",
    };
  }
  return { field: "endpoint", message: "Unsupported Docker endpoint." };
}

export function validateDockerProfile(
  input: Omit<TestDockerInput, never> & { displayName?: string }
): ValidationError[] {
  const errors: ValidationError[] = [];

  const endpointErr = validateDockerEndpoint(input.endpoint, input.contextName);
  if (endpointErr) errors.push(endpointErr);
  const optionError = optionLikeError({ contextName: input.contextName });
  if (optionError) errors.push(optionError);

  return errors;
}

export function validateSshProfile(input: Partial<TestSshInput>): ValidationError[] {
  const errors: ValidationError[] = [];

  if (!input.host?.trim()) {
    errors.push({ field: "host", message: "Host is required." });
  }

  const port = Number(input.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push({ field: "port", message: "Port must be between 1 and 65535." });
  }

  if (!input.username?.trim()) {
    errors.push({ field: "username", message: "Username is required." });
  }

  if (input.authMethod === "key") {
    if (!input.keyPath?.trim()) {
      errors.push({ field: "keyPath", message: "Key path is required for key-based auth." });
    }
  }

  const optionError = sshOptionLikeError(input);
  if (optionError) errors.push(optionError);

  return errors;
}

/* ------------------------------------------------------------------ */
/* Docker CLI                                                           */
/* ------------------------------------------------------------------ */

export const DEFAULT_DOCKER_ENDPOINT = "unix:///var/run/docker.sock";
export const DOCKER_CLI_NOT_FOUND = "docker CLI not found. Install Docker and ensure it is in PATH.";

/** Global `docker` flags that select the daemon of a profile. */
export function buildDockerEndpointArgs(
  profile: { endpoint?: string; contextName?: string },
  env: Record<string, string | undefined>,
): string[] {
  const contextName = profile.contextName?.trim();
  const optionError = optionLikeError({ contextName });
  if (optionError) throw new Error(optionError.message);
  if (contextName) return ["--context", contextName];
  const { endpoint } = profile;
  // No -H for the default: it would override the CLI's current context and DOCKER_HOST,
  // and the socket may not exist (Colima, OrbStack, some Docker Desktop setups).
  if (!endpoint || endpoint === DEFAULT_DOCKER_ENDPOINT) {
    // DOCKER_HOST then picks the daemon. The CLI reads a value without a scheme as TCP.
    const host = env.DOCKER_HOST?.trim();
    if (host && !/^(unix|npipe|ssh|fd):\/\//i.test(host) && !env.DOCKER_TLS_VERIFY) {
      throw new Error("DOCKER_HOST points to TCP without TLS verification. Configure TLS in a named Docker context and select that context.");
    }
    return [];
  }
  if (endpoint.startsWith("unix://") || endpoint.startsWith("npipe://")) return ["-H", endpoint];
  throw new Error("Direct Docker TCP is blocked. Configure TLS in a named Docker context and select that context.");
}

/** Names the daemon `buildDockerEndpointArgs` selects, for profile lists and the status bar. */
export function dockerTargetLabel(profile: { endpoint?: string; contextName?: string }): string {
  const { endpoint } = profile;
  const contextName = profile.contextName?.trim();
  const custom = endpoint === DEFAULT_DOCKER_ENDPOINT ? undefined : endpoint;
  if (contextName) return custom ? `${contextName} · ${custom}` : contextName;
  // The UI cannot see DOCKER_HOST, so it must not promise the current context.
  return custom || "Predefinito della CLI Docker";
}

/** User-facing text for a failed `docker` invocation. */
export function dockerErrorMessage(error: unknown, platform: string): string {
  if ((error as { code?: unknown } | null)?.code === "ENOENT") return DOCKER_CLI_NOT_FOUND;
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("permission denied")) {
    if (platform === "darwin") {
      return "Permission denied connecting to Docker. Check that Docker Desktop, Colima or OrbStack is running and accessible to your user.";
    }
    if (platform === "win32") {
      return "Permission denied connecting to Docker. Check that Docker Desktop is running and accessible to your user.";
    }
    return "Permission denied connecting to Docker socket. Add your user to the docker group.";
  }
  if (/connection refused|cannot connect to the docker daemon|failed to connect to the docker api/i.test(message)) {
    return "Connection refused. Is the Docker daemon running?";
  }
  return message.slice(0, 300);
}

/* ------------------------------------------------------------------ */
/* Profile serialisation / deserialisation                              */
/* ------------------------------------------------------------------ */

/** Sanitise a raw parsed-JSON value into a DockerProfile or null. */
export function deserialiseDockerProfile(raw: unknown): DockerProfile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    r["type"] !== "docker" ||
    typeof r["id"] !== "string" ||
    typeof r["displayName"] !== "string" ||
    typeof r["endpoint"] !== "string" ||
    typeof r["createdAt"] !== "string" ||
    typeof r["updatedAt"] !== "string"
  ) {
    return null;
  }
  return {
    type: "docker",
    id: r["id"] as string,
    displayName: r["displayName"] as string,
    endpoint: r["endpoint"] as string,
    contextName: typeof r["contextName"] === "string" ? r["contextName"] : undefined,
    createdAt: r["createdAt"] as string,
    updatedAt: r["updatedAt"] as string,
  };
}

/** Sanitise a raw parsed-JSON value into an SshProfile or null. */
export function deserialiseSshProfile(raw: unknown): SshProfile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    r["type"] !== "ssh" ||
    typeof r["id"] !== "string" ||
    typeof r["displayName"] !== "string" ||
    typeof r["host"] !== "string" ||
    typeof r["port"] !== "number" ||
    typeof r["username"] !== "string" ||
    (r["authMethod"] !== "key" && r["authMethod"] !== "password") ||
    typeof r["createdAt"] !== "string" ||
    typeof r["updatedAt"] !== "string"
  ) {
    return null;
  }
  return {
    type: "ssh",
    id: r["id"] as string,
    displayName: r["displayName"] as string,
    host: r["host"] as string,
    port: r["port"] as number,
    username: r["username"] as string,
    authMethod: r["authMethod"] as "key" | "password",
    keyPath: typeof r["keyPath"] === "string" ? r["keyPath"] : undefined,
    initialDirectory: typeof r["initialDirectory"] === "string" ? r["initialDirectory"] : undefined,
    knownHostFingerprint: typeof r["knownHostFingerprint"] === "string" ? r["knownHostFingerprint"] : undefined,
    knownHostKeyType: typeof r["knownHostKeyType"] === "string" ? r["knownHostKeyType"] : undefined,
    createdAt: r["createdAt"] as string,
    updatedAt: r["updatedAt"] as string,
  };
}

export function validateLocalProfile(
  input: Partial<Pick<LocalShellProfile, "displayName" | "shellPath" | "workingDirectory">>
): ValidationError[] {
  const errors: ValidationError[] = [];
  if (!input.displayName || input.displayName.trim().length === 0) {
    errors.push({ field: "displayName", message: "Display name is required." });
  }
  return errors;
}

export function deserialiseLocalProfile(raw: unknown): LocalShellProfile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    r["type"] !== "local" ||
    typeof r["id"] !== "string" ||
    typeof r["displayName"] !== "string" ||
    typeof r["createdAt"] !== "string" ||
    typeof r["updatedAt"] !== "string"
  ) {
    return null;
  }
  return {
    type: "local",
    id: r["id"] as string,
    displayName: r["displayName"] as string,
    shellPath: typeof r["shellPath"] === "string" ? r["shellPath"] : undefined,
    workingDirectory: typeof r["workingDirectory"] === "string" ? r["workingDirectory"] : undefined,
    createdAt: r["createdAt"] as string,
    updatedAt: r["updatedAt"] as string,
  };
}

export function deserialiseProfile(raw: unknown): ConnectionProfile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r["type"] === "docker") return deserialiseDockerProfile(raw);
  if (r["type"] === "ssh") return deserialiseSshProfile(raw);
  if (r["type"] === "local") return deserialiseLocalProfile(raw);
  return null;
}

/** Strip secrets before returning a profile to the frontend. */
export function stripSecrets(profile: ConnectionProfile): ConnectionProfile {
  if (profile.type === "ssh") {
    // knownHostFingerprint is security metadata, not a secret — keep it.
    // keyPath is a local file path, not secret.
    return { ...profile };
  }
  return { ...profile };
}
