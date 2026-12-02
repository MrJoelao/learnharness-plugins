/**
 * Terminal Engine – unit tests (Task 2).
 * Tests cover pure logic in core/terminal types and session validation.
 * Node integration tests for PTY are excluded (require a real TTY).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { backendWorkingDirectory } from "../src/backend/terminal-manager.ts";
import { canHandleEscape, nextEscapePanelState } from "../src/core/terminal-panel-state.ts";
import {
  TOPIC_TERM_DATA,
  TOPIC_TERM_STATUS,
} from "../src/types/terminal.ts";
import type {
  TerminalSession,
  CreateSessionInput,
  ResizeSessionInput,
  SendInputInput,
  PanelState,
} from "../src/types/terminal.ts";

// =========================================================================
// Type constants
// =========================================================================

test("backend PTY working directory uses the platform home directory", () => {
  assert.equal(backendWorkingDirectory(), homedir());
  assert.notEqual(backendWorkingDirectory(), "/");
});

test("TOPIC_TERM_DATA is a non-empty string", () => {
  assert.ok(typeof TOPIC_TERM_DATA === "string" && TOPIC_TERM_DATA.length > 0);
});

test("TOPIC_TERM_STATUS is a non-empty string", () => {
  assert.ok(typeof TOPIC_TERM_STATUS === "string" && TOPIC_TERM_STATUS.length > 0);
});

test("TOPIC_TERM_DATA and TOPIC_TERM_STATUS are distinct", () => {
  assert.notEqual(TOPIC_TERM_DATA, TOPIC_TERM_STATUS);
});

// =========================================================================
// TerminalSession shape validation
// =========================================================================

test("TerminalSession: valid starting session", () => {
  const session: TerminalSession = {
    id: "sess-1",
    connectionType: "docker",
    profile: {
      type: "docker",
      id: "p1",
      displayName: "Local Docker",
      endpoint: "unix:///var/run/docker.sock",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    containerTarget: "my-container",
    status: "starting",
    cols: 80,
    rows: 24,
    createdAt: new Date().toISOString(),
  };
  assert.equal(session.status, "starting");
  assert.equal(session.cols, 80);
  assert.equal(session.rows, 24);
  assert.equal(session.containerTarget, "my-container");
});

test("TerminalSession: SSH session without containerTarget", () => {
  const session: TerminalSession = {
    id: "sess-2",
    connectionType: "ssh",
    profile: {
      type: "ssh",
      id: "p2",
      displayName: "My Server",
      host: "example.com",
      port: 22,
      username: "user",
      authMethod: "key",
      keyPath: "~/.ssh/id_rsa",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    status: "ready",
    cols: 120,
    rows: 40,
    createdAt: new Date().toISOString(),
  };
  assert.equal(session.containerTarget, undefined);
  assert.equal(session.connectionType, "ssh");
});

// =========================================================================
// Input shape validation helpers
// =========================================================================

function isValidCreateSessionInput(v: unknown): v is CreateSessionInput {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    (r["connectionType"] === "docker" || r["connectionType"] === "ssh") &&
    typeof r["profileId"] === "string" &&
    r["profileId"].length > 0
  );
}

test("CreateSessionInput: valid docker input", () => {
  const input: CreateSessionInput = {
    connectionType: "docker",
    profileId: "p1",
    containerId: "ctr1",
    cols: 80,
    rows: 24,
  };
  assert.ok(isValidCreateSessionInput(input));
});

test("CreateSessionInput: valid ssh input (no containerId)", () => {
  const input: CreateSessionInput = {
    connectionType: "ssh",
    profileId: "p2",
  };
  assert.ok(isValidCreateSessionInput(input));
});

test("CreateSessionInput: invalid (empty profileId)", () => {
  const bad = { connectionType: "docker", profileId: "" };
  assert.ok(!isValidCreateSessionInput(bad));
});

test("CreateSessionInput: invalid (bad connectionType)", () => {
  const bad = { connectionType: "local", profileId: "p1" };
  assert.ok(!isValidCreateSessionInput(bad));
});

// =========================================================================
// ResizeSessionInput
// =========================================================================

test("ResizeSessionInput: valid resize", () => {
  const input: ResizeSessionInput = { sessionId: "s1", cols: 120, rows: 40 };
  assert.equal(input.cols, 120);
  assert.equal(input.rows, 40);
});

// =========================================================================
// SendInputInput
// =========================================================================

test("SendInputInput: valid send", () => {
  const input: SendInputInput = { sessionId: "s1", data: "ls -la\r" };
  assert.equal(input.data, "ls -la\r");
});

// =========================================================================
// PanelState values
// =========================================================================

const PANEL_STATES: PanelState[] = ["pill", "expanded", "minimized", "fullscreen"];

test("PanelState: all 4 states are distinct strings", () => {
  const unique = new Set(PANEL_STATES);
  assert.equal(unique.size, 4);
});

test("PanelState: pill is the initial/compact state", () => {
  const initial: PanelState = "pill";
  assert.ok(PANEL_STATES.includes(initial));
});

test("Escape moves an expanded terminal to pill, then to minimized bubble", () => {
  assert.equal(nextEscapePanelState("expanded"), "pill");
  assert.equal(nextEscapePanelState("pill"), "minimized");
  assert.equal(nextEscapePanelState("fullscreen"), "expanded");
  assert.equal(nextEscapePanelState("minimized"), null);
});

test("Escape cooldown rejects rapid repeats but accepts the next deliberate press", () => {
  const cooldownMs = 360;
  assert.equal(canHandleEscape(1_000, 0, cooldownMs), true);
  assert.equal(canHandleEscape(1_200, 1_000, cooldownMs), false);
  assert.equal(canHandleEscape(1_360, 1_000, cooldownMs), true);
});

// =========================================================================
// Base64 encoding round-trip (matches backend btoa encoding)
// =========================================================================

test("base64 encode/decode round-trip for terminal data", () => {
  const original = "user@host:~$ ls -la\r\ndrwxr-xr-x 5 user user\r\n";
  // Simulate backend encoding
  const encoded = Buffer.from(original, "utf-8").toString("base64");
  // Simulate frontend decoding
  const decoded = Buffer.from(encoded, "base64").toString("utf-8");
  assert.equal(decoded, original);
});

test("base64 round-trip handles ANSI escape sequences", () => {
  const ansi = "\x1b[32mGreen text\x1b[0m\r\n";
  const encoded = Buffer.from(ansi, "utf-8").toString("base64");
  const decoded = Buffer.from(encoded, "base64").toString("utf-8");
  assert.equal(decoded, ansi);
});
