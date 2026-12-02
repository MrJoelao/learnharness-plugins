import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginBackendContext, PluginFrontendContext } from "learnharness-plugin-api";
import {
  clearCachedPdfFiles,
  deleteCachedPdfFile,
  readCachedPdfFile,
  registerPdfCacheHandlers,
  writeCachedPdfFile,
} from "../src/backend/pdf-cache-manager.ts";
import {
  clearCachedPdfs,
  deleteCachedPdf,
  getCachedPdf,
  saveCachedPdf,
} from "../src/ui/pdf-workspace/pdf-document-cache.ts";

const workspacePath = new URL("../src/ui/pdf-workspace/index.ts", import.meta.url);
const stylesPath = new URL("../src/styles.css", import.meta.url);
const cachePath = new URL("../src/ui/pdf-workspace/pdf-document-cache.ts", import.meta.url);

test("persists PDF and text file bytes before including their tab in saved workspace state", async () => {
  const workspace = await readFile(workspacePath, "utf8");
  const getSavedStateStart = workspace.indexOf("getSavedState() {");
  const getSavedStateEnd = workspace.indexOf("onEvent(listener)", getSavedStateStart);
  const getSavedState = workspace.slice(getSavedStateStart, getSavedStateEnd);
  const loadStart = workspace.indexOf("async function loadPdfFile(");
  const loadEnd = workspace.indexOf("/* Toolbar sync", loadStart);
  const loadPdfFile = workspace.slice(loadStart, loadEnd);
  const loadTextStart = workspace.indexOf("async function loadTextFile(");
  const loadTextEnd = workspace.indexOf("async function loadPdfFile(", loadTextStart);
  const loadTextFile = workspace.slice(loadTextStart, loadTextEnd);
  const restoreStart = workspace.indexOf("async restoreState(state)");
  const restoreEnd = workspace.indexOf("setPersistenceEnabled,", restoreStart);
  const restoreState = workspace.slice(restoreStart, restoreEnd);

  assert.match(getSavedState, /cachedPdfIds\.has\(id\)/);
  assert.match(getSavedState, /textTabs\.get\(id\)/);
  assert.match(getSavedState, /activeText\?\.name/);
  assert.match(loadPdfFile, /await cachePdfBytes\(id, file\.name, cacheCopy(?:, fileHandle)?\);[\s\S]*emit\(\{ type: "tab-opened", tabId: id, name: file\.name \}\);/);
  assert.match(loadTextFile, /await cachePdfBytes\(tab\.id, file\.name, buffer\);[\s\S]*emit\(\{ type: "tab-opened", tabId: tab\.id, name: file\.name \}\);/);
  assert.match(restoreState, /classifyLocalFile\(meta\.name\)/);
  assert.match(restoreState, /await loadTextFile\(file, null, meta, false\)/);
});

test("opens the standard file picker synchronously on the first click", async () => {
  const [workspace, cache] = await Promise.all([
    readFile(workspacePath, "utf8"),
    readFile(cachePath, "utf8"),
  ]);
  const pickerStart = workspace.indexOf("function openLocalFiles(): void {");
  const pickerEnd = workspace.indexOf("fileInput.addEventListener", pickerStart);
  const openLocalFiles = workspace.slice(pickerStart, pickerEnd);

  assert.match(openLocalFiles, /setFileNotice\(""\);\s*fileInput\.click\(\);/);
  assert.doesNotMatch(openLocalFiles, /await|showOpenFilePicker/);
  assert.match(workspace, /File non trovati o non accessibili/);
  assert.doesNotMatch(cache, /fileHandle\?:/);
});

test("document notices have a host button to dismiss them", async () => {
  const [workspace, styles] = await Promise.all([
    readFile(workspacePath, "utf8"),
    readFile(stylesPath, "utf8"),
  ]);

  assert.match(workspace, /label: "Chiudi avviso"/);
  assert.match(workspace, /onClick: \(\) => setFileNotice\(""\)/);
  assert.match(workspace, /fileNoticeMessage\.textContent = message/);
  assert.match(styles, /\.lh-root \.slp-document-notice\s*\{[^}]*display:\s*flex;/s);
});

test("backend PDF cache persists bytes per workspace across restarts and rejects unsafe IDs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shelldesk-pdf-cache-"));
  try {
    const pdfA = Buffer.from("%PDF-1.4 workspace-a");
    const pdfB = Buffer.from("%PDF-1.4 workspace-b");

    await writeCachedPdfFile(dir, "ws-1", "tab-1", pdfA);
    await writeCachedPdfFile(dir, "ws-2", "tab-1", pdfB);

    assert.deepEqual(await readCachedPdfFile(dir, "ws-1", "tab-1"), pdfA);
    assert.deepEqual(await readCachedPdfFile(dir, "ws-2", "tab-1"), pdfB);
    assert.equal(await readCachedPdfFile(dir, "ws-1", "missing"), undefined);

    await assert.rejects(() => writeCachedPdfFile(dir, "../escape", "tab-1", pdfA));
    assert.equal(await readCachedPdfFile(dir, "ws-1", "../escape"), undefined);

    await deleteCachedPdfFile(dir, "ws-1", "tab-1");
    assert.equal(await readCachedPdfFile(dir, "ws-1", "tab-1"), undefined);
    assert.deepEqual(await readCachedPdfFile(dir, "ws-2", "tab-1"), pdfB);

    await clearCachedPdfFiles(dir);
    assert.equal(await readCachedPdfFile(dir, "ws-2", "tab-1"), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("frontend PDF cache client round-trips bytes through backend handlers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shelldesk-pdf-ipc-"));
  const handlers = new Map<string, (input: unknown) => unknown | Promise<unknown>>();
  const backendCtx = {
    dataDirectory: dir,
    handle(name: string, handler: (input: unknown) => unknown | Promise<unknown>) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  } as unknown as PluginBackendContext;
  const frontendCtx = {
    call<T = unknown>(name: string, input?: unknown): Promise<T> {
      const handler = handlers.get(name);
      if (!handler) throw new Error(`Missing handler: ${name}`);
      return Promise.resolve(handler(input) as T);
    },
  } as unknown as PluginFrontendContext;

  const unregister = registerPdfCacheHandlers(backendCtx);
  try {
    const sample = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    await saveCachedPdf(frontendCtx, "ws-alpha", { id: "tab-abc", bytes: sample.buffer });

    const loaded = await getCachedPdf(frontendCtx, "ws-alpha", "tab-abc");
    assert.ok(loaded);
    assert.deepEqual(new Uint8Array(loaded.bytes), sample);
    assert.equal(await getCachedPdf(frontendCtx, "ws-beta", "tab-abc"), undefined);

    await deleteCachedPdf(frontendCtx, "ws-alpha", "tab-abc");
    assert.equal(await getCachedPdf(frontendCtx, "ws-alpha", "tab-abc"), undefined);

    await saveCachedPdf(frontendCtx, "ws-alpha", { id: "tab-abc", bytes: sample.buffer });
    await clearCachedPdfs(frontendCtx);
    assert.equal(await getCachedPdf(frontendCtx, "ws-alpha", "tab-abc"), undefined);
  } finally {
    unregister();
    await rm(dir, { recursive: true, force: true });
  }
});
