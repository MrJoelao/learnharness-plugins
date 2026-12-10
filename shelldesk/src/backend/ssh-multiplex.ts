/**
 * OpenSSH connection sharing: the terminal's ssh is the master, and batch commands
 * for the same connection run through it, so a password typed in the terminal also
 * serves Lab Check and the assistant.
 */

import { rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { targetIdentity } from "../core/terminal-reattach.ts";
import type { ConnectionProfile } from "../types/connection.ts";

/** sun_path holds 104 bytes on macOS, and ssh binds "<path>.<16 random chars>" first. */
const MAX_CONTROL_PATH_BYTES = 104 - 1 - 17;

/** Live control sockets by connection, oldest first: the last one is the newest terminal. */
const masters = new Map<string, string[]>();

/** A connection as the terminal reattaches it: workspace, profile and where it leads. */
export function connectionKey(workspaceId: string | undefined, profile: ConnectionProfile): string {
  return JSON.stringify([workspaceId ?? null, profile.id, targetIdentity(profile)]);
}

export interface ControlSocket {
  path: string;
  /** Forgets the socket and removes its directory. Safe to call more than once. */
  close: () => void;
}

/**
 * A socket path in a new 0700 directory, registered for `key`. Undefined where ssh
 * cannot share connections (Windows) or the path would not fit in a socket address.
 */
export async function openControlSocket(key: string, platform: NodeJS.Platform = process.platform): Promise<ControlSocket | undefined> {
  if (platform === "win32") return undefined;
  const directory = await mkdtemp(join(tmpdir(), "shd-"));
  const path = join(directory, "s");
  const remove = () => {
    // The exiting master unlinks its socket too. Racing it inside a recursive rm would end
    // that rm at the vanished entry, which `force` hides, and leave the directory behind.
    rmSync(path, { force: true });
    rmSync(directory, { recursive: true, force: true });
  };
  if (Buffer.byteLength(path) > MAX_CONTROL_PATH_BYTES) {
    remove();
    return undefined;
  }
  masters.set(key, [...(masters.get(key) ?? []), path]);
  let closed = false;
  return {
    path,
    close() {
      if (closed) return;
      closed = true;
      const live = (masters.get(key) ?? []).filter((candidate) => candidate !== path);
      if (live.length > 0) masters.set(key, live);
      else masters.delete(key);
      remove();
    },
  };
}

export function masterControlPath(key: string): string | undefined {
  return masters.get(key)?.at(-1);
}

/**
 * The terminal (`master`) creates the socket and takes it down when it exits; a batch
 * command only joins it, and connects on its own when no master is listening. Without a
 * path, ssh_config cannot make ssh reuse a connection ShellDesk has not verified.
 */
export function controlArgs(controlPath: string | undefined, master: boolean): string[] {
  if (!controlPath) return ["-o", "ControlPath=none"];
  // ssh expands "%" tokens in ControlPath and splits unquoted values at spaces.
  const value = `ControlPath="${controlPath.replaceAll("%", "%%")}"`;
  return master
    ? ["-o", "ControlMaster=auto", "-o", value, "-o", "ControlPersist=no"]
    : ["-o", "ControlMaster=no", "-o", value];
}
