/**
 * How the user's ssh_config reaches a profile's destination, as told by `ssh -G`.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sanitizeChildEnv } from "./local-shell.ts";

const execFileAsync = promisify(execFile);

export interface SshTarget {
  /** Host name, address or ssh_config alias. */
  host: string;
  port: number;
  username: string;
}

let testConfigFile: string | undefined;

/** ssh ignores HOME when it looks for ~/.ssh/config, so tests pass their file with `-F`. */
export function setSshConfigFileForTests(path: string | undefined): void {
  testConfigFile = path;
}

export function sshConfigArgs(): string[] {
  return testConfigFile ? ["-F", testConfigFile] : [];
}

/**
 * `-p` beats the `Port` of ssh_config. 22 is the form's default, so it means "not set":
 * ssh then uses the configured port, or 22.
 */
export function sshPortArgs(port: number): string[] {
  return port === 22 ? [] : ["-p", String(port)];
}

/** Environment for an ssh without a terminal: a jump host must fail instead of prompting. */
export function batchSshEnv(): Record<string, string> {
  return { ...sanitizeChildEnv(), SSH_ASKPASS_REQUIRE: "never" };
}

/** The effective configuration for a destination, keyed by lower-case option name. */
export async function sshEffectiveConfig(target: SshTarget): Promise<Map<string, string>> {
  const dump = (extra: string[]) => execFileAsync(
    "ssh",
    [...sshConfigArgs(), "-G", ...extra, ...sshPortArgs(target.port), "--", `${target.username}@${target.host}`],
    { env: sanitizeChildEnv(), timeout: 5_000, windowsHide: true },
  );
  // Even `-G` refuses ForkAfterAuthentication without a command, which proves it is configured.
  let forks = false;
  const { stdout } = await dump([]).catch((error: { stderr?: string }) => {
    if (!error.stderr?.includes("Cannot fork into background")) throw error;
    forks = true;
    return dump(["-o", "ForkAfterAuthentication=no"]);
  });
  const options = new Map<string, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const space = line.indexOf(" ");
    const name = line.slice(0, space);
    if (space > 0 && !options.has(name)) options.set(name, line.slice(space + 1));
  }
  if (forks) options.set("forkafterauthentication", "yes");
  return options;
}

/** The effective configuration, or nothing when ssh cannot report it. */
export async function sshConfigOrEmpty(target: SshTarget): Promise<Map<string, string>> {
  return sshEffectiveConfig(target).catch(() => new Map<string, string>());
}

/**
 * Options that undo ssh_config settings which would break or hijack a session. An older
 * client does not know all of them; `ssh -G` reporting one proves that this one does.
 */
export function sshOverrideArgs(config: Map<string, string>, { remoteCommand }: { remoteCommand: boolean }): string[] {
  // "none" opens nothing and hangs; "subsystem" runs that instead of a shell or command.
  const sessionType = config.get("sessiontype") ?? "default";
  return [
    // A forked ssh reports success at once and cannot give a terminal its shell.
    ...(config.get("forkafterauthentication") === "yes" ? ["-o", "ForkAfterAuthentication=no"] : []),
    ...(sessionType !== "default" ? ["-o", "SessionType=default"] : []),
    // It could vouch for a key other than the pinned one.
    ...(config.has("knownhostscommand") ? ["-o", "KnownHostsCommand=none"] : []),
    // ssh refuses a command on the command line next to a configured one.
    // Under SessionType subsystem it names a subsystem, not a command for the shell.
    ...((remoteCommand || sessionType === "subsystem") && config.has("remotecommand") ? ["-o", "RemoteCommand=none"] : []),
  ];
}

export interface SshRoute {
  /** Where the connection goes after aliases are resolved. */
  hostname: string;
  port: number;
  /** The name ssh looks up in known_hosts. */
  knownHostsName: string;
  /** Reached through ProxyJump or ProxyCommand, so only ssh itself can get there. */
  proxied: boolean;
  knownHostsCommand: boolean;
  forkAfterAuthentication: boolean;
}

export async function resolveSshRoute(target: SshTarget): Promise<SshRoute> {
  let options = new Map<string, string>();
  try {
    options = await sshEffectiveConfig(target);
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: string; message: string };
    // A missing ssh is reported by the step that needs it.
    if (failure.code !== "ENOENT") {
      throw new Error(`ssh could not read its configuration: ${(failure.stderr?.trim() || failure.message).slice(0, 300)}`);
    }
  }
  const isSet = (name: string) => (options.get(name) ?? "none") !== "none";
  const hostname = options.get("hostname") || target.host;
  const port = Number(options.get("port")) || target.port;
  return {
    hostname,
    port,
    knownHostsName: options.get("hostkeyalias") || (port === 22 ? hostname : `[${hostname}]:${port}`),
    proxied: isSet("proxyjump") || isSet("proxycommand"),
    knownHostsCommand: isSet("knownhostscommand"),
    forkAfterAuthentication: options.has("forkafterauthentication"),
  };
}
