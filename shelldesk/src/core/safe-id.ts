const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export function isSafeId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID_PATTERN.test(value);
}
