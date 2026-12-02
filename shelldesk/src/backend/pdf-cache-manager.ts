import type { PluginBackendContext } from "learnharness-plugin-api";
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const CACHE_DIR_NAME = "pdf-cache";
const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const MAX_CACHED_PDF_BYTES = 100 * 1024 * 1024;

function isSafeId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID_PATTERN.test(value);
}

function getCacheRoot(dataDirectory: string): string {
  return join(dataDirectory, CACHE_DIR_NAME);
}

function getWorkspaceCacheDir(dataDirectory: string, workspaceId: string): string {
  return join(getCacheRoot(dataDirectory), workspaceId);
}

function getPdfCachePath(dataDirectory: string, workspaceId: string, id: string): string {
  return join(getWorkspaceCacheDir(dataDirectory, workspaceId), `${id}.pdf`);
}

export async function readCachedPdfFile(
  dataDirectory: string,
  workspaceId: string,
  id: string,
): Promise<Buffer | undefined> {
  if (!isSafeId(workspaceId) || !isSafeId(id)) return undefined;
  try {
    return await readFile(getPdfCachePath(dataDirectory, workspaceId, id));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return undefined;
    throw error;
  }
}

export async function writeCachedPdfFile(
  dataDirectory: string,
  workspaceId: string,
  id: string,
  bytes: Buffer,
): Promise<void> {
  if (!isSafeId(workspaceId) || !isSafeId(id)) {
    throw new Error("Identificativo cache PDF non valido.");
  }
  if (bytes.byteLength > MAX_CACHED_PDF_BYTES) {
    throw new Error("Il PDF supera la dimensione massima consentita per la cache.");
  }
  const dir = getWorkspaceCacheDir(dataDirectory, workspaceId);
  await mkdir(dir, { recursive: true });
  await writeFile(getPdfCachePath(dataDirectory, workspaceId, id), bytes);
}

export async function deleteCachedPdfFile(
  dataDirectory: string,
  workspaceId: string,
  id: string,
): Promise<void> {
  if (!isSafeId(workspaceId) || !isSafeId(id)) return;
  await rm(getPdfCachePath(dataDirectory, workspaceId, id), { force: true });
}

export async function clearCachedPdfFiles(dataDirectory: string): Promise<void> {
  await rm(getCacheRoot(dataDirectory), { recursive: true, force: true });
}

export function registerPdfCacheHandlers(ctx: PluginBackendContext): () => void {
  const handles = [
    ctx.handle("pdf-cache-get", async (raw) => {
      const input = (raw ?? {}) as { workspaceId?: unknown; id?: unknown };
      if (!isSafeId(input.workspaceId) || !isSafeId(input.id)) {
        return { ok: false, error: "Identificativo cache PDF non valido." };
      }
      const bytes = await readCachedPdfFile(ctx.dataDirectory, input.workspaceId, input.id);
      if (!bytes) return { ok: true, found: false };
      return { ok: true, found: true, bytesBase64: bytes.toString("base64") };
    }),
    ctx.handle("pdf-cache-save", async (raw) => {
      const input = (raw ?? {}) as {
        workspaceId?: unknown;
        id?: unknown;
        bytesBase64?: unknown;
        chunkIndex?: unknown;
        totalChunks?: unknown;
        uploadId?: unknown;
      };
      if (!isSafeId(input.workspaceId) || !isSafeId(input.id) || typeof input.bytesBase64 !== "string") {
        return { ok: false, error: "Dati cache PDF non validi." };
      }
      const bytes = Buffer.from(input.bytesBase64, "base64");
      const isChunked = input.chunkIndex !== undefined || input.totalChunks !== undefined;
      if (!isChunked) {
        try {
          await writeCachedPdfFile(ctx.dataDirectory, input.workspaceId, input.id, bytes);
          return { ok: true };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }

      if (
        typeof input.chunkIndex !== "number"
        || typeof input.totalChunks !== "number"
        || !Number.isInteger(input.chunkIndex)
        || !Number.isInteger(input.totalChunks)
        || input.chunkIndex < 0
        || input.totalChunks < 1
        || input.totalChunks > 256
        || input.chunkIndex >= input.totalChunks
        || !isSafeId(input.uploadId)
      ) {
        return { ok: false, error: "Parametri chunk cache PDF non validi." };
      }

      const dir = getWorkspaceCacheDir(ctx.dataDirectory, input.workspaceId);
      const partPath = join(dir, `${input.id}.${input.uploadId}.part`);
      try {
        await mkdir(dir, { recursive: true });
        if (input.chunkIndex === 0) {
          if (bytes.byteLength > MAX_CACHED_PDF_BYTES) {
            throw new Error("Il PDF supera la dimensione massima consentita per la cache.");
          }
          await writeFile(partPath, bytes);
        } else {
          const existing = await stat(partPath);
          if (existing.size + bytes.byteLength > MAX_CACHED_PDF_BYTES) {
            await rm(partPath, { force: true });
            throw new Error("Il PDF supera la dimensione massima consentita per la cache.");
          }
          await appendFile(partPath, bytes);
        }
        if (input.chunkIndex === input.totalChunks - 1) {
          await rename(partPath, getPdfCachePath(ctx.dataDirectory, input.workspaceId, input.id));
        }
        return { ok: true };
      } catch (error) {
        await rm(partPath, { force: true }).catch(() => undefined);
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }),
    ctx.handle("pdf-cache-delete", async (raw) => {
      const input = (raw ?? {}) as { workspaceId?: unknown; id?: unknown };
      if (!isSafeId(input.workspaceId) || !isSafeId(input.id)) {
        return { ok: false, error: "Identificativo cache PDF non valido." };
      }
      await deleteCachedPdfFile(ctx.dataDirectory, input.workspaceId, input.id);
      return { ok: true };
    }),
    ctx.handle("pdf-cache-clear", async () => {
      await clearCachedPdfFiles(ctx.dataDirectory);
      return { ok: true };
    }),
  ];

  return () => handles.forEach((unregister) => unregister());
}
