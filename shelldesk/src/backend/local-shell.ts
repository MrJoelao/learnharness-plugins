import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";

let cachedWinShell: string | null = null;

function isExecutableAvailable(command: string): boolean {
  try {
    const result = spawnSync(command, ["-NoLogo", "-NoProfile", "-Command", "exit 0"], {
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
): { file: string; args: string[] } {
  const shellPath = resolveLocalShell(explicitShellPath, platform, env);
  const name = basename(shellPath).toLowerCase();

  if (platform === "win32") {
    if (name === "cmd.exe" || name === "cmd") {
      return { file: shellPath, args: ["/d", "/s", "/c", `chcp 65001 >nul && ${command}`] };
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

export function buildLocalShellEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") next[key] = value;
  }
  if (platform !== "win32" && !next.LANG) {
    next.LANG = "en_US.UTF-8";
  }
  return next;
}
