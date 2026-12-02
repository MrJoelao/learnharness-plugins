export interface TextDraftSnapshot {
  value: string;
  savedValue: string;
}

/**
 * Bounded LRU in-memory cache for opened workspace documents.
 * Keeps recently used document bytes in RAM to avoid repeated IPC/base64
 * round-trips on tab switches while capping memory usage.
 */
export class InMemoryDocumentCache {
  private readonly maxBytes: number;
  private readonly entries = new Map<string, ArrayBuffer>();
  private readonly textDrafts = new Map<string, TextDraftSnapshot>();
  private totalBytes = 0;

  constructor(maxBytes = 64 * 1024 * 1024) {
    this.maxBytes = Math.max(0, maxBytes);
  }

  private key(workspaceId: string, id: string): string {
    return `${workspaceId}:${id}`;
  }

  get bytesUsed(): number {
    return this.totalBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  get(workspaceId: string, id: string): ArrayBuffer | undefined {
    const k = this.key(workspaceId, id);
    const existing = this.entries.get(k);
    if (!existing) return undefined;
    // Refresh LRU order.
    this.entries.delete(k);
    this.entries.set(k, existing);
    return existing;
  }

  set(workspaceId: string, id: string, bytes: ArrayBuffer): void {
    const k = this.key(workspaceId, id);
    const previous = this.entries.get(k);
    if (previous) {
      this.entries.delete(k);
      this.totalBytes -= previous.byteLength;
    }

    if (bytes.byteLength > this.maxBytes) return;

    while (this.totalBytes + bytes.byteLength > this.maxBytes && this.entries.size > 0) {
      const oldest = this.entries.entries().next().value;
      if (!oldest) break;
      this.entries.delete(oldest[0]);
      this.totalBytes -= oldest[1].byteLength;
    }

    this.entries.set(k, bytes.slice(0));
    this.totalBytes += bytes.byteLength;
  }

  delete(workspaceId: string, id: string): void {
    const k = this.key(workspaceId, id);
    const existing = this.entries.get(k);
    if (existing) {
      this.entries.delete(k);
      this.totalBytes -= existing.byteLength;
    }
    this.textDrafts.delete(k);
  }

  setTextDraft(workspaceId: string, id: string, draft: TextDraftSnapshot): void {
    this.textDrafts.set(this.key(workspaceId, id), { ...draft });
  }

  getTextDraft(workspaceId: string, id: string): TextDraftSnapshot | undefined {
    return this.textDrafts.get(this.key(workspaceId, id));
  }

  deleteTextDraft(workspaceId: string, id: string): void {
    this.textDrafts.delete(this.key(workspaceId, id));
  }

  clearAll(): void {
    this.entries.clear();
    this.textDrafts.clear();
    this.totalBytes = 0;
  }
}
