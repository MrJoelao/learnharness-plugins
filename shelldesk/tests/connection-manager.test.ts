import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateDockerEndpoint,
  validateDockerProfile,
  validateSshProfile,
  deserialiseDockerProfile,
  deserialiseSshProfile,
  deserialiseProfile,
  stripSecrets,
  generateId,
  hostPinFor,
} from "../src/core/connection-logic.ts";
import type { DockerProfile, SshProfile } from "../src/types/connection.ts";

// =========================================================================
// generateId
// =========================================================================
test("generateId: returns non-empty string", () => {
  const id = generateId();
  assert.ok(typeof id === "string" && id.length > 0);
});

test("generateId: two calls produce different values", () => {
  const a = generateId();
  const b = generateId();
  assert.notEqual(a, b);
});

// =========================================================================
// validateDockerEndpoint
// =========================================================================
test("validateDockerEndpoint: accepts unix socket", () => {
  assert.equal(validateDockerEndpoint("unix:///var/run/docker.sock"), null);
});

test("validateDockerEndpoint: accepts Windows named pipe", () => {
  assert.equal(validateDockerEndpoint("npipe:////./pipe/docker_engine"), null);
});

test("validateDockerEndpoint: blocks direct Docker TCP", () => {
  const err = validateDockerEndpoint("tcp://192.168.1.100:2376");
  assert.ok(err !== null);
  assert.equal(err.field, "contextName");
});

test("validateDockerEndpoint: allows TCP only through a named Docker context", () => {
  assert.equal(validateDockerEndpoint("tcp://192.168.1.100:2376", "secure-remote"), null);
});

test("validateDockerEndpoint: rejects HTTP Docker endpoints", () => {
  const err = validateDockerEndpoint("http://192.168.1.100:2375");
  assert.ok(err !== null);
});

test("validateDockerEndpoint: rejects empty string", () => {
  const err = validateDockerEndpoint("");
  assert.ok(err !== null);
  assert.equal(err.field, "endpoint");
});

test("validateDockerEndpoint: rejects invalid scheme", () => {
  const err = validateDockerEndpoint("docker://localhost");
  assert.ok(err !== null);
  assert.equal(err.field, "endpoint");
});

// =========================================================================
// validateDockerProfile
// =========================================================================
test("validateDockerProfile: valid input returns empty errors", () => {
  const errors = validateDockerProfile({ endpoint: "unix:///var/run/docker.sock" });
  assert.equal(errors.length, 0);
});

test("validateDockerProfile: remote TCP requires a named TLS context", () => {
  assert.ok(validateDockerProfile({ endpoint: "tcp://example.invalid:2376" }).some((error) => error.field === "contextName"));
  assert.equal(validateDockerProfile({ endpoint: "tcp://example.invalid:2376", contextName: "secure-remote" }).length, 0);
});

test("validateDockerProfile: empty endpoint returns error", () => {
  const errors = validateDockerProfile({ endpoint: "" });
  assert.ok(errors.length > 0);
  assert.ok(errors.some((e) => e.field === "endpoint"));
});

// =========================================================================
// validateSshProfile
// =========================================================================
test("validateSshProfile: valid key-based profile returns no errors", () => {
  const errors = validateSshProfile({
    host: "192.168.1.1",
    port: 22,
    username: "ubuntu",
    authMethod: "key",
    keyPath: "~/.ssh/id_rsa",
  });
  assert.equal(errors.length, 0);
});

test("validateSshProfile: missing host returns error", () => {
  const errors = validateSshProfile({
    host: "",
    port: 22,
    username: "ubuntu",
    authMethod: "key",
  });
  assert.ok(errors.some((e) => e.field === "host"));
});

test("validateSshProfile: invalid port returns error", () => {
  const errors = validateSshProfile({
    host: "myhost",
    port: 99999,
    username: "ubuntu",
    authMethod: "key",
  });
  assert.ok(errors.some((e) => e.field === "port"));
});

test("validateSshProfile: missing username returns error", () => {
  const errors = validateSshProfile({
    host: "myhost",
    port: 22,
    username: "",
    authMethod: "key",
  });
  assert.ok(errors.some((e) => e.field === "username"));
});

test("validateSshProfile: key auth with no keyPath returns error", () => {
  const errors = validateSshProfile({
    host: "myhost",
    port: 22,
    username: "ubuntu",
    authMethod: "key",
    keyPath: "",
  });
  assert.ok(errors.some((e) => e.field === "keyPath"));
});

test("validateSshProfile: password auth does not require keyPath", () => {
  const errors = validateSshProfile({
    host: "myhost",
    port: 22,
    username: "ubuntu",
    authMethod: "password",
  });
  assert.equal(errors.length, 0);
});

// =========================================================================
// Deserialisation
// =========================================================================
test("deserialiseDockerProfile: valid input returns profile", () => {
  const raw = {
    type: "docker",
    id: "abc",
    displayName: "Local Docker",
    endpoint: "unix:///var/run/docker.sock",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
  const profile = deserialiseDockerProfile(raw);
  assert.ok(profile !== null);
  assert.equal(profile!.type, "docker");
  assert.equal(profile!.id, "abc");
  assert.equal(profile!.displayName, "Local Docker");
  assert.equal(profile!.endpoint, "unix:///var/run/docker.sock");
  assert.equal(profile!.contextName, undefined);
});

test("deserialiseDockerProfile: missing required field returns null", () => {
  assert.equal(deserialiseDockerProfile({ type: "docker" }), null);
  assert.equal(deserialiseDockerProfile(null), null);
  assert.equal(deserialiseDockerProfile("string"), null);
});

test("deserialiseSshProfile: valid input returns profile", () => {
  const raw = {
    type: "ssh",
    id: "s1",
    displayName: "My Server",
    host: "10.0.0.1",
    port: 22,
    username: "admin",
    authMethod: "key",
    keyPath: "~/.ssh/id_ed25519",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
  const profile = deserialiseSshProfile(raw);
  assert.ok(profile !== null);
  assert.equal(profile!.type, "ssh");
  assert.equal(profile!.host, "10.0.0.1");
  assert.equal(profile!.keyPath, "~/.ssh/id_ed25519");
  assert.equal(profile!.initialDirectory, undefined);
});

test("deserialiseSshProfile: invalid authMethod returns null", () => {
  const raw = {
    type: "ssh",
    id: "s2",
    displayName: "Bad",
    host: "h",
    port: 22,
    username: "u",
    authMethod: "agent",  // invalid
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };
  assert.equal(deserialiseSshProfile(raw), null);
});

test("deserialiseProfile: dispatches correctly by type", () => {
  const docker = { type: "docker", id: "d1", displayName: "D", endpoint: "unix:///var/run/docker.sock", createdAt: "2024-01-01T00:00:00Z", updatedAt: "2024-01-01T00:00:00Z" };
  const ssh = { type: "ssh", id: "s1", displayName: "S", host: "h", port: 22, username: "u", authMethod: "key", createdAt: "2024-01-01T00:00:00Z", updatedAt: "2024-01-01T00:00:00Z" };
  const unknown = { type: "ftp", id: "f1" };

  assert.equal(deserialiseProfile(docker)?.type, "docker");
  assert.equal(deserialiseProfile(ssh)?.type, "ssh");
  assert.equal(deserialiseProfile(unknown), null);
});

// =========================================================================
// Serialisation round-trip (no data loss)
// =========================================================================
test("Docker profile survives JSON round-trip", () => {
  const original: DockerProfile = {
    type: "docker",
    id: "rt-1",
    displayName: "Round-trip",
    endpoint: "unix:///var/run/docker.sock",
    contextName: "myctx",
    createdAt: "2024-06-01T12:00:00Z",
    updatedAt: "2024-06-01T13:00:00Z",
  };
  const json = JSON.stringify(original);
  const restored = deserialiseDockerProfile(JSON.parse(json) as unknown);
  assert.ok(restored !== null);
  assert.deepEqual(restored, original);
});

test("SSH profile survives JSON round-trip", () => {
  const original: SshProfile = {
    type: "ssh",
    id: "rt-2",
    displayName: "Round-trip SSH",
    host: "192.168.1.50",
    port: 2222,
    username: "deploy",
    authMethod: "key",
    keyPath: "~/.ssh/deploy_key",
    initialDirectory: "/var/www",
    knownHostFingerprint: "SHA256:abc123",
    knownHostKeyType: "ssh-ed25519",
    createdAt: "2024-06-01T12:00:00Z",
    updatedAt: "2024-06-01T13:00:00Z",
  };
  const json = JSON.stringify(original);
  const restored = deserialiseSshProfile(JSON.parse(json) as unknown);
  assert.ok(restored !== null);
  assert.deepEqual(restored, original);
});

// =========================================================================
// stripSecrets
// =========================================================================
test("stripSecrets: returns a copy (no mutation)", () => {
  const profile: DockerProfile = {
    type: "docker",
    id: "x",
    displayName: "X",
    endpoint: "unix:///var/run/docker.sock",
    createdAt: "now",
    updatedAt: "now",
  };
  const stripped = stripSecrets(profile);
  assert.notEqual(stripped, profile);
  assert.deepEqual(stripped, profile);
});

// =========================================================================
// Storage mock – simulates backend profile read/write logic
// =========================================================================
test("Storage mock: save and retrieve profiles", async () => {
  // Simulate what the backend does in memory
  const store: Record<string, string> = {};

  async function writeProfiles(profiles: DockerProfile[]): Promise<void> {
    store["profiles"] = JSON.stringify(profiles);
  }

  async function readProfiles(): Promise<DockerProfile[]> {
    if (!store["profiles"]) return [];
    const parsed = JSON.parse(store["profiles"]) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const p = deserialiseDockerProfile(item);
      return p ? [p] : [];
    });
  }

  const p1: DockerProfile = {
    type: "docker",
    id: "p1",
    displayName: "Docker Local",
    endpoint: "unix:///var/run/docker.sock",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z",
  };

  await writeProfiles([p1]);
  const profiles = await readProfiles();
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0]!.id, "p1");
  assert.equal(profiles[0]!.displayName, "Docker Local");
});

test("Storage mock: delete profile", async () => {
  const store: Record<string, string> = {};

  async function writeProfiles(profiles: DockerProfile[]): Promise<void> {
    store["profiles"] = JSON.stringify(profiles);
  }

  async function readProfiles(): Promise<DockerProfile[]> {
    if (!store["profiles"]) return [];
    const parsed = JSON.parse(store["profiles"]) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      const p = deserialiseDockerProfile(item);
      return p ? [p] : [];
    });
  }

  const p1: DockerProfile = { type: "docker", id: "p1", displayName: "A", endpoint: "unix:///var/run/docker.sock", createdAt: "now", updatedAt: "now" };
  const p2: DockerProfile = { type: "docker", id: "p2", displayName: "B", endpoint: "tcp://localhost:2376", createdAt: "now", updatedAt: "now" };

  await writeProfiles([p1, p2]);
  let profiles = await readProfiles();
  assert.equal(profiles.length, 2);

  // Delete p1
  await writeProfiles(profiles.filter((p) => p.id !== "p1"));
  profiles = await readProfiles();
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0]!.id, "p2");
});

// =========================================================================
// hostPinFor
// =========================================================================
test("hostPinFor: a pin follows its host and port only", () => {
  const saved = { host: "a", port: 22, knownHostFingerprint: "SHA256:saved", knownHostKeyType: "ssh-ed25519" };
  const tested = { host: "b", port: 22, knownHostFingerprint: "SHA256:tested", knownHostKeyType: "ssh-rsa" };
  const pin = (host: string, port: number) => hostPinFor({ host, port }, tested, saved);
  assert.deepEqual(pin("a", 22), { knownHostFingerprint: "SHA256:saved", knownHostKeyType: "ssh-ed25519" });
  assert.deepEqual(pin("b", 22), { knownHostFingerprint: "SHA256:tested", knownHostKeyType: "ssh-rsa" });
  assert.deepEqual(pin("a", 2222), {});
  assert.deepEqual(pin("c", 22), {});
  assert.deepEqual(hostPinFor({ host: "a", port: 22 }, null, { host: "a", port: 22 }), {});
});
