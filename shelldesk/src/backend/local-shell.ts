import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname } from "node:path";

let cachedWinShell: string | null = null;

function isExecutableAvailable(command: string): boolean {
  try {
    const result = spawnSync(command, ["-NoLogo", "-NoProfile", "-Command", "exit 0"], {
      env: sanitizeChildEnv(),
      timeout: 1_500,
      windowsHide: true,
      stdio: "ignore",
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function resolveLocalShell(
  explicitShellPath?: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const custom = explicitShellPath?.trim();
  if (custom) return custom;

  if (platform === "win32") {
    if (!cachedWinShell) {
      if (isExecutableAvailable("pwsh.exe")) cachedWinShell = "pwsh.exe";
      else if (isExecutableAvailable("powershell.exe")) cachedWinShell = "powershell.exe";
      else cachedWinShell = env.COMSPEC?.trim() || "cmd.exe";
    }
    return cachedWinShell;
  }

  const userShell = env.SHELL?.trim();
  if (userShell) return userShell;
  return platform === "darwin" ? "/bin/zsh" : "/bin/bash";
}

/** node-pty searches PATH on Windows for the exact file name, without adding ".exe". */
export function ptyExecutable(file: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" && !extname(file) ? `${file}.exe` : file;
}

export function buildLocalPtyArgs(
  shellPath: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const name = basename(shellPath).toLowerCase();
  if (platform === "win32") {
    if (name === "powershell.exe" || name === "powershell") {
      return ["-NoLogo", "-NoExit", "-Command", "[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8"];
    }
    if (name === "pwsh.exe" || name === "pwsh") {
      return ["-NoLogo"];
    }
    if (name === "cmd.exe" || name === "cmd") {
      return ["/K", "chcp 65001 >nul"];
    }
    return [];
  }

  if (name === "zsh" || name === "bash" || name === "fish") {
    return ["-l"];
  }
  return [];
}

export function buildLocalExecInvocation(
  command: string,
  explicitShellPath?: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; args: string[]; windowsVerbatimArguments?: true } {
  const shellPath = resolveLocalShell(explicitShellPath, platform, env);
  const name = basename(shellPath).toLowerCase();

  if (platform === "win32") {
    if (name === "cmd.exe" || name === "cmd") {
      // cmd does not understand the backslash escaping Node would apply to quotes.
      return { file: shellPath, args: ["/d", "/s", "/c", `"chcp 65001 >nul && ${command}"`], windowsVerbatimArguments: true };
    }
    if (name === "pwsh.exe" || name === "pwsh") {
      return { file: shellPath, args: ["-NoLogo", "-NoProfile", "-Command", command] };
    }
    return {
      file: shellPath,
      args: ["-NoLogo", "-NoProfile", "-Command", `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${command}`],
    };
  }

  return { file: shellPath, args: ["-lc", command] };
}

export function resolveLocalWorkingDirectory(explicitDir?: string): string {
  const candidate = explicitDir?.trim();
  if (candidate && isDirectory(candidate)) return candidate;
  return homedir();
}

// LearnHarness server internals and app-held secrets that user-facing children must not inherit.
const HOST_ONLY_ENV_NAME = /^(NODE_ENV|PORT|HOSTNAME|(ELECTRON|LH|__NEXT)_.*)$|_(API_KEY|TOKEN|SECRET)$/;

/** The environment for every child process ShellDesk spawns. */
export function sanitizeChildEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    // Windows environment variable names are case-insensitive.
    const name = platform === "win32" ? key.toUpperCase() : key;
    if (typeof value === "string" && !HOST_ONLY_ENV_NAME.test(name)) next[key] = value;
  }
  return next;
}

/** Makes bash report each command's exit status as OSC 133;D, preserving `$?` for later hooks. Constant: never built from input. */
export const EXIT_CODE_PROMPT_COMMAND = "__lh_ec=$?; printf '\\033]133;D;%s\\007' \"$__lh_ec\"; (exit $__lh_ec)";

function isBashShell(shellPath: string): boolean {
  return /^bash(\.exe)?$/i.test(basename(shellPath));
}

export function buildLocalShellEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const next = sanitizeChildEnv(env, platform);
  if (platform !== "win32" && !next.LANG) {
    next.LANG = "en_US.UTF-8";
  }
  return next;
}

/** Extra env for an interactive local PTY: exit-code reporting for bash on non-Windows hosts. */
export function localPtyExtraEnv(shellPath: string, platform: NodeJS.Platform = process.platform): Record<string, string> {
  return platform !== "win32" && isBashShell(shellPath) ? { PROMPT_COMMAND: EXIT_CODE_PROMPT_COMMAND } : {};
}
