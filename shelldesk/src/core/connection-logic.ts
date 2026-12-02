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
/* Validation                                                           */
/* ------------------------------------------------------------------ */

export interface ValidationError {
  field: string;
  message: string;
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

  return errors;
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

/* ------------------------------------------------------------------ */
/* Host-key change detection                                            */
/* ------------------------------------------------------------------ */

/**
 * Returns true when a known fingerprint exists and the new one differs.
 * A missing known fingerprint is first-use TOFU — not a change.
 */
export function isHostKeyChanged(
  knownFingerprint: string | undefined,
  newFingerprint: string
): boolean {
  if (!knownFingerprint) return false;
  return knownFingerprint !== newFingerprint;
}
