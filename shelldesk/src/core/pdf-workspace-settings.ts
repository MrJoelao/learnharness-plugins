export interface PdfWorkspaceSettings {
  rememberOpenPdfs: boolean;
}

export const DEFAULT_PDF_WORKSPACE_SETTINGS: PdfWorkspaceSettings = {
  rememberOpenPdfs: true,
};

export function parsePdfWorkspaceSettings(value: unknown): PdfWorkspaceSettings | null {
  if (typeof value !== "object" || value === null) return null;
  const settings = value as Record<string, unknown>;
  if (!Object.hasOwn(settings, "rememberOpenPdfs")) return null;
  if (typeof settings.rememberOpenPdfs !== "boolean") return null;
  return { rememberOpenPdfs: settings.rememberOpenPdfs };
}
