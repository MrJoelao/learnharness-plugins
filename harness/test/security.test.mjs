import assert from "node:assert/strict";
import test from "node:test";
import { childEnv, sanitizeEvidence } from "../lib/preview-pure.mjs";

test("child environment is an explicit allowlist", () => {
  assert.deepEqual(childEnv({ PATH: "/bin", HOME: "/home/test", API_KEY: "secret", CUSTOM_PASSWORD: "secret", NODE_OPTIONS: "--require evil", AGENT_BROWSER_CDP: "9222" }), { PATH: "/bin", HOME: "/home/test" });
});

test("nested evidence redacts paths, URLs and known secret values", () => {
  const result = sanitizeEvidence({ findings: [{ detail: "/home/test/project leaked shortsecret https://localhost/path?token=abc" }] }, { home: "/home/test" }, { API_KEY: "shortsecret" });
  assert.deepEqual(result, { findings: [{ detail: "~/project leaked <redacted> https://localhost/path" }] });
});
