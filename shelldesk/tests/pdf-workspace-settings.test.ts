import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PDF_WORKSPACE_SETTINGS,
  parsePdfWorkspaceSettings,
} from "../src/core/pdf-workspace-settings.ts";

test("remembers open PDFs by default", () => {
  assert.deepEqual(DEFAULT_PDF_WORKSPACE_SETTINGS, { rememberOpenPdfs: true });
});

test("parses a valid PDF workspace setting", () => {
  assert.deepEqual(parsePdfWorkspaceSettings({ rememberOpenPdfs: false }), { rememberOpenPdfs: false });
});

test("rejects malformed PDF workspace settings", () => {
  assert.equal(parsePdfWorkspaceSettings(null), null);
  assert.equal(parsePdfWorkspaceSettings({ rememberOpenPdfs: "yes" }), null);
  assert.equal(parsePdfWorkspaceSettings({}), null);
});
