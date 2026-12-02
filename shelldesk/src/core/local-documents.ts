export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_DOCUMENT_TABS = 20;

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".mdx", ".json", ".yaml", ".yml",
  ".toml", ".ini", ".csv", ".log", ".xml", ".html", ".htm",
  ".css", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py",
  ".sh", ".bash", ".zsh", ".sql", ".conf", ".properties", ".env",
  ".gitignore", ".dockerignore", ".editorconfig", ".npmrc",
]);

const TEXT_FILENAMES = new Set(["dockerfile", "makefile", "license", "readme"]);

export type LocalFileKind = "pdf" | "text" | "unsupported";

export function classifyLocalFile(name: string, mimeType = ""): LocalFileKind {
  const normalizedName = name.toLowerCase();
  if (mimeType === "application/pdf" || normalizedName.endsWith(".pdf")) return "pdf";
  if (TEXT_FILENAMES.has(normalizedName) || normalizedName.startsWith(".env.")) return "text";

  const dot = normalizedName.lastIndexOf(".");
  if (dot < 0) return "unsupported";
  return TEXT_EXTENSIONS.has(normalizedName.slice(dot)) ? "text" : "unsupported";
}

export function decodeTextFile(buffer: ArrayBuffer): string {
  if (buffer.byteLength > MAX_TEXT_FILE_BYTES) {
    throw new Error("Il file supera il limite di 2 MiB.");
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw new Error("Il file non contiene testo UTF-8 valido.");
  }
}

export function canOpenDocument(openCount: number): boolean {
  return Number.isInteger(openCount) && openCount >= 0 && openCount < MAX_DOCUMENT_TABS;
}
