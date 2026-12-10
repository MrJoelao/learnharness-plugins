/** Credential redaction shared by terminal and assistant context. Pure. */

/** Remove common credential forms before terminal output is sent to a model. */
export function redactSensitiveText(value: string): string {
  return value
    .replace(/(["']?authorization["']?\s*:\s*["']?(?:bearer|basic)\s+)[^\s,"';}]+(["']?)/gi, "$1[REDACTED]$2")
    .replace(/((?:"?(?:[A-Z0-9_]{0,64}(?:PASSWORD|PASSWD|TOKEN|SECRET|API[_-]?KEY|ACCESS[_-]?KEY)[A-Z0-9_]{0,64}|password|passwd|token|secret|api[_-]?key)"?)\s*[=:]\s*["']?)[^\s,"';}]+["']?/gi, "$1[REDACTED]")
    .replace(/(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s:@/]{1,128}:)[^\s/]{1,256}@(?=[^\s@/]+)/gi, "$1[REDACTED]@")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[PRIVATE KEY REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g, "[REDACTED TOKEN]");
}

/** Redact key material whose BEGIN or END marker fell outside a truncated window. */
export function redactPartialPrivateKeys(value: string): string {
  let out = value;
  const ends = [...out.matchAll(/-----END [A-Z ]*PRIVATE KEY-----/g)];
  const lastEnd = ends.at(-1);
  if (lastEnd) out = "[PRIVATE KEY REDACTED]" + out.slice(lastEnd.index + lastEnd[0].length);
  const begin = /-----BEGIN [A-Z ]*PRIVATE KEY-----/.exec(out);
  if (begin) out = out.slice(0, begin.index) + "[PRIVATE KEY REDACTED]";
  return out;
}
