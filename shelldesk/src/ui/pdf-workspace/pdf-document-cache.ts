import type { PluginFrontendContext } from "learnharness-plugin-api";
import { InMemoryDocumentCache, type TextDraftSnapshot } from "../../core/memory-document-cache.ts";

export interface CachedPdfDocument {
  id: string;
  bytes: ArrayBuffer;
}

const memoryCache = new InMemoryDocumentCache(64 * 1024 * 1024);

interface PdfCacheGetResult {
  ok: boolean;
  found?: boolean;
  bytesBase64?: string;
  error?: string;
}

interface PdfCacheWriteResult {
  ok: boolean;
  error?: string;
}

const BASE64_CHUNK_SIZE = 0x8000;
const UPLOAD_CHUNK_BYTES = 512 * 1024;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + BASE64_CHUNK_SIZE);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function getCachedPdf(
  ctx: PluginFrontendContext,
  workspaceId: string,
  id: string,
): Promise<CachedPdfDocument | undefined> {
  const inMemory = memoryCache.get(workspaceId, id);
  if (inMemory) {
    return { id, bytes: inMemory.slice(0) };
  }
  const result = await ctx.call<PdfCacheGetResult>("pdf-cache-get", { workspaceId, id });
  if (!result.ok) throw new Error(result.error ?? "Operazione archivio PDF non riuscita.");
  if (!result.found || typeof result.bytesBase64 !== "string") return undefined;
  const bytes = base64ToArrayBuffer(result.bytesBase64);
  memoryCache.set(workspaceId, id, bytes);
  return { id, bytes };
}

export async function saveCachedPdf(
  ctx: PluginFrontendContext,
  workspaceId: string,
  document: CachedPdfDocument,
): Promise<void> {
  memoryCache.set(workspaceId, document.id, document.bytes);
  if (document.bytes.byteLength <= UPLOAD_CHUNK_BYTES) {
    const bytesBase64 = arrayBufferToBase64(document.bytes);
    const result = await ctx.call<PdfCacheWriteResult>("pdf-cache-save", {
      workspaceId,
      id: document.id,
      bytesBase64,
    });
    if (!result.ok) throw new Error(result.error ?? "Impossibile salvare il PDF nella cache locale.");
    return;
  }

  const totalChunks = Math.ceil(document.bytes.byteLength / UPLOAD_CHUNK_BYTES);
  const uploadId = crypto.randomUUID();
  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
    const start = chunkIndex * UPLOAD_CHUNK_BYTES;
    const end = Math.min(document.bytes.byteLength, start + UPLOAD_CHUNK_BYTES);
    const bytesBase64 = arrayBufferToBase64(document.bytes.slice(start, end));
    const result = await ctx.call<PdfCacheWriteResult>("pdf-cache-save", {
      workspaceId,
      id: document.id,
      bytesBase64,
      chunkIndex,
      totalChunks,
      uploadId,
    });
    if (!result.ok) throw new Error(result.error ?? "Impossibile salvare il PDF nella cache locale.");
  }
}

export async function deleteCachedPdf(
  ctx: PluginFrontendContext,
  workspaceId: string,
  id: string,
): Promise<void> {
  memoryCache.delete(workspaceId, id);
  const result = await ctx.call<PdfCacheWriteResult>("pdf-cache-delete", { workspaceId, id });
  if (!result.ok) throw new Error(result.error ?? "Impossibile rimuovere il PDF dalla cache locale.");
}

export async function clearCachedPdfs(ctx: PluginFrontendContext): Promise<void> {
  memoryCache.clearAll();
  const result = await ctx.call<PdfCacheWriteResult>("pdf-cache-clear");
  if (!result.ok) throw new Error(result.error ?? "Impossibile svuotare la cache PDF locale.");
}

export function setCachedTextDraft(workspaceId: string, id: string, draft: TextDraftSnapshot): void {
  memoryCache.setTextDraft(workspaceId, id, draft);
}

export function getCachedTextDraft(workspaceId: string, id: string): TextDraftSnapshot | undefined {
  return memoryCache.getTextDraft(workspaceId, id);
}

export function deleteCachedTextDraft(workspaceId: string, id: string): void {
  memoryCache.deleteTextDraft(workspaceId, id);
}
