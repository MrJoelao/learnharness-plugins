import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_DOCUMENT_TABS,
  MAX_TEXT_FILE_BYTES,
  classifyLocalFile,
  decodeTextFile,
  canOpenDocument,
} from "../src/core/local-documents.ts";

test("classifies PDF and common local text file formats", () => {
  assert.equal(classifyLocalFile("guide.PDF", "application/pdf"), "pdf");
  assert.equal(classifyLocalFile("notes.markdown", "text/markdown"), "text");
  assert.equal(classifyLocalFile("settings.yaml", "application/octet-stream"), "text");
  assert.equal(classifyLocalFile("Dockerfile", "text/plain"), "text");
  assert.equal(classifyLocalFile(".env.development", "text/plain"), "text");
  assert.equal(classifyLocalFile("photo.png", "image/png"), "unsupported");
});

test("does not treat unknown extensions as text based on MIME alone", () => {
  assert.equal(classifyLocalFile("secret.bin", "text/plain"), "unsupported");
});

test("accepts UTF-8 text up to the configured limit", () => {
  const value = decodeTextFile(new TextEncoder().encode("caffè").buffer);
  assert.equal(value, "caffè");
  assert.equal(MAX_TEXT_FILE_BYTES, 2 * 1024 * 1024);
});

test("rejects text files over the configured size limit", () => {
  const bytes = new Uint8Array(MAX_TEXT_FILE_BYTES + 1);
  assert.throws(() => decodeTextFile(bytes.buffer), /2 MiB/);
});

test("rejects malformed UTF-8 instead of silently replacing bytes", () => {
  assert.throws(() => decodeTextFile(new Uint8Array([0xc3, 0x28]).buffer), /UTF-8/);
});

test("caps all open document tabs at twenty", () => {
  assert.equal(MAX_DOCUMENT_TABS, 20);
  assert.equal(canOpenDocument(19), true);
  assert.equal(canOpenDocument(20), false);
});
