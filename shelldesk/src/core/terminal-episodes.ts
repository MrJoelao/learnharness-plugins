/** Per-session terminal command episodes from OSC 133/633/7 or a keystroke heuristic. Pure: no DOM, no I/O. */

import { redactPartialPrivateKeys, redactSensitiveText } from "./redact.ts";

export interface TerminalEpisode {
  readonly id: string;
  readonly command: string | null;
  readonly cwd: string | null;
  readonly exitCode: number | null;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly outputExcerpt: string;
  readonly source: "osc133" | "heuristic";
}

export interface TerminalEpisodeTrackerOptions {
  maxEpisodes?: number;
  maxExcerptChars?: number;
  now?: () => number;
}

export interface TerminalEpisodeTracker {
  ingestOutput(data: string): void;
  ingestInput(data: string): void;
  episodes(): readonly TerminalEpisode[];
  currentCwd(): string | null;
  /** Increments whenever an episode starts or finishes. */
  version(): number;
}

export interface TerminalEpisodeStore {
  get(sessionId: string): TerminalEpisodeTracker;
  delete(sessionId: string): void;
}

const DEFAULT_MAX_EPISODES = 25;
const DEFAULT_MAX_EXCERPT_CHARS = 2_000;
const MAX_PENDING_ESCAPE = 4_096;
const MAX_COMMAND_CHARS = 2_000;
const PROMPT_TAIL_CHARS = 200;
const PASSWORD_PROMPT = /(password|passphrase|passcode|pin)[^\n]*:[ \t]*$/i;

interface Open {
  id: string;
  command: string | null;
  cwd: string | null;
  startedAt: number;
  source: "osc133" | "heuristic";
  raw: string;
  redacted: string | null;
}

type Phase = "idle" | "input" | "output";
type Scan = { kind: "text"; end: number } | { kind: "osc"; body: string; end: number } | { kind: "skip"; end: number } | { kind: "partial" };

function scanEscape(s: string, i: number): Scan {
  const next = s[i + 1];
  if (next === undefined) return { kind: "partial" };
  if (next === "]") {
    for (let j = i + 2; j < s.length; j++) {
      if (s[j] === "\x07") return { kind: "osc", body: s.slice(i + 2, j), end: j + 1 };
      if (s[j] === "\x1b") {
        if (j + 1 >= s.length) return { kind: "partial" };
        if (s[j + 1] === "\\") return { kind: "osc", body: s.slice(i + 2, j), end: j + 2 };
      }
    }
    return { kind: "partial" };
  }
  if (next === "[") {
    for (let j = i + 2; j < s.length; j++) {
      const c = s.charCodeAt(j);
      if (c >= 0x40 && c <= 0x7e) return { kind: "skip", end: j + 1 };
    }
    return { kind: "partial" };
  }
  if (next === "P" || next === "_" || next === "^" || next === "X") {
    const st = s.indexOf("\x1b\\", i + 2);
    return st < 0 ? { kind: "partial" } : { kind: "skip", end: st + 2 };
  }
  if (next >= " " && next <= "/") {
    return i + 2 >= s.length ? { kind: "partial" } : { kind: "skip", end: i + 3 };
  }
  return { kind: "skip", end: i + 2 };
}

/** Stateful splitter into text and OSC bodies; escapes are removed. Partial escapes carry over between calls. */
function createTokenizer(onText: (t: string) => void, onOsc: (body: string) => void): (data: string) => void {
  let carry = "";
  let discarding = false;
  return (chunk) => {
    const data = carry + chunk;
    carry = "";
    let i = 0;
    let textStart = 0;
    if (discarding) {
      const end = stringTerminatorEnd(data, 0);
      if (end < 0) {
        if (data.endsWith("\x1b")) carry = "\x1b";
        return;
      }
      discarding = false;
      i = textStart = end;
    }
    while (i < data.length) {
      const esc = data.indexOf("\x1b", i);
      if (esc < 0) break;
      const r = scanEscape(data, esc);
      if (esc > textStart) onText(data.slice(textStart, esc));
      if (r.kind === "partial") {
        const rest = data.slice(esc);
        if (rest.length <= MAX_PENDING_ESCAPE) carry = rest;
        else {
          discarding = true;
          if (rest.endsWith("\x1b")) carry = "\x1b";
        }
        return;
      }
      if (r.kind === "osc") onOsc(r.body);
      i = textStart = r.end;
    }
    if (textStart < data.length) onText(data.slice(textStart));
  };
}

/** Index just past the first BEL or ESC \ at or after `from`, or -1. */
function stringTerminatorEnd(s: string, from: number): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\x07") return j + 1;
    if (s[j] === "\x1b" && s[j + 1] === "\\") return j + 2;
  }
  return -1;
}

function cleanOutput(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

function applyTyped(buffer: string, text: string): string {
  let out = buffer;
  for (const ch of text) {
    if (ch === "\b" || ch === "\x7f") out = out.slice(0, -1);
    else if (ch === "\x15" || ch === "\x03") out = "";
    else if (ch >= " " && ch !== "\x7f") out += ch;
  }
  return out.length > MAX_COMMAND_CHARS ? out.slice(0, MAX_COMMAND_CHARS) : out;
}

function decodeFileUrl(body: string): string | null {
  const path = /^file:\/\/[^/]*(\/.*)$/.exec(body)?.[1];
  if (path === undefined) return null;
  try { return decodeURIComponent(path); } catch { return path; }
}

function unescapeVsCode(text: string): string {
  return text.replace(/\\x([0-9a-fA-F]{2})|\\\\/g, (m, hex: string | undefined) => (hex ? String.fromCharCode(parseInt(hex, 16)) : "\\"));
}

export function createTerminalEpisodeTracker(options: TerminalEpisodeTrackerOptions = {}): TerminalEpisodeTracker {
  const maxEpisodes = Math.max(1, options.maxEpisodes ?? DEFAULT_MAX_EPISODES);
  const maxExcerpt = Math.max(1, options.maxExcerptChars ?? DEFAULT_MAX_EXCERPT_CHARS);
  const now = options.now ?? Date.now;

  const done: TerminalEpisode[] = [];
  let open: Open | null = null;
  let counter = 0;
  let version = 0;
  let cwd: string | null = null;
  let oscSeen = false;
  let phase: Phase = "idle";
  let typed = "";
  let pendingCommand: string | null = null;
  let heurLine = "";
  let outTail = "";

  const excerpt = (o: Open): string => (o.redacted ??= redactPartialPrivateKeys(redactSensitiveText(o.raw)).slice(-maxExcerpt));

  function finish(exitCode: number | null) {
    if (!open) return;
    version++;
    done.push({
      id: open.id, command: open.command, cwd: open.cwd, exitCode, startedAt: open.startedAt,
      endedAt: now(), outputExcerpt: excerpt(open), source: open.source,
    });
    if (done.length > maxEpisodes) done.splice(0, done.length - maxEpisodes);
    open = null;
  }

  function begin(command: string | null, source: Open["source"]) {
    version++;
    open = { id: `ep-${++counter}`, command: command?.trim() || null, cwd, startedAt: now(), source, raw: "", redacted: null };
  }

  function appendOutput(text: string) {
    if (!open) return;
    const raw = open.raw + cleanOutput(text);
    open.raw = raw.length > maxExcerpt * 4 ? raw.slice(-maxExcerpt * 4) : raw;
    open.redacted = null;
  }

  function onText(text: string) {
    if (!oscSeen) outTail = (outTail + text.replace(/\r/g, "")).slice(-PROMPT_TAIL_CHARS);
    if (phase === "input") typed = applyTyped(typed, text.replace(/[\r\n]/g, ""));
    else if (phase === "output" || (!oscSeen && open)) appendOutput(text.replace(/\r/g, ""));
  }

  function onOsc(body: string) {
    const [code, ...rest] = body.split(";");
    if (code === "7") {
      const p = decodeFileUrl(rest.join(";"));
      if (p !== null) cwd = p;
      return;
    }
    if (code === "633") {
      if (rest[0] === "E") pendingCommand = unescapeVsCode(rest.slice(1).join(";")).slice(0, MAX_COMMAND_CHARS);
      else if (rest[0] === "P" && rest[1]?.startsWith("Cwd=")) cwd = unescapeVsCode(rest.slice(1).join(";").slice(4));
      else if (rest[0] === "A" || rest[0] === "B" || rest[0] === "C" || rest[0] === "D") marker(rest[0], rest[1]);
      return;
    }
    if (code === "133" && rest[0]) marker(rest[0], rest[1]);
  }

  function marker(kind: string, arg: string | undefined) {
    if (!oscSeen && kind === "D") {
      // Only exit codes are reported (injected PROMPT_COMMAND): keep the keystroke heuristic for commands.
      if (open) finish(arg !== undefined && /^-?\d+$/.test(arg) ? Number(arg) : null);
      return;
    }
    if (!oscSeen && (kind === "B" || kind === "C")) {
      oscSeen = true;
      if (open?.source === "heuristic") finish(null);
    }
    if (kind === "A") {
      phase = "idle";
    } else if (kind === "B") {
      phase = "input";
      typed = "";
    } else if (kind === "C") {
      if (phase === "output") return;
      if (open) finish(null);
      begin(pendingCommand ?? typed, "osc133");
      pendingCommand = null;
      typed = "";
      phase = "output";
    } else if (kind === "D") {
      if (open) {
        const code = arg !== undefined && /^-?\d+$/.test(arg) ? Number(arg) : null;
        finish(code);
      }
      pendingCommand = null;
      phase = "idle";
    }
  }

  const tokenizeOutput = createTokenizer(onText, onOsc);
  const tokenizeInput = createTokenizer((text) => {
      for (const ch of text) {
        if (ch === "\r" || ch === "\n") {
          const command = heurLine.trim();
          heurLine = "";
          if (command && !PASSWORD_PROMPT.test(outTail)) {
            finish(null);
            begin(command, "heuristic");
          }
        } else {
          heurLine = applyTyped(heurLine, ch);
        }
      }
    }, () => {});

  return {
    ingestOutput(data) {
      tokenizeOutput(data);
    },
    ingestInput(data) {
      if (!oscSeen) tokenizeInput(data);
    },
    episodes() {
      if (!open) return done.slice();
      return [...done, {
        id: open.id, command: open.command, cwd: open.cwd, exitCode: null, startedAt: open.startedAt,
        endedAt: null, outputExcerpt: excerpt(open), source: open.source,
      }];
    },
    currentCwd: () => cwd,
    version: () => version,
  };
}

export function createTerminalEpisodeStore(options: TerminalEpisodeTrackerOptions = {}): TerminalEpisodeStore {
  const trackers = new Map<string, TerminalEpisodeTracker>();
  return {
    get(sessionId) {
      let tracker = trackers.get(sessionId);
      if (!tracker) {
        tracker = createTerminalEpisodeTracker(options);
        trackers.set(sessionId, tracker);
      }
      return tracker;
    },
    delete(sessionId) {
      trackers.delete(sessionId);
    },
  };
}

function formatEpisode(e: TerminalEpisode, excerptChars: number): string {
  const status = e.endedAt === null ? "running" : e.exitCode === null ? "unknown" : String(e.exitCode);
  const tags = [e.cwd ? `[cwd: ${e.cwd}]` : null, `[exit: ${status}]`].filter(Boolean).join(" ");
  const head = `$ ${e.command ?? "(unknown command)"}  ${tags}`;
  const body = excerptChars > 0 ? e.outputExcerpt.trimEnd().slice(-excerptChars) : "";
  return body ? `${head}\n${body}` : head;
}

/** Compact prompt block, oldest to newest, newest episodes win when over `maxChars`. */
export function formatEpisodesForPrompt(episodes: readonly TerminalEpisode[], opts: { maxChars?: number } = {}): string {
  const budget = opts.maxChars ?? 4_000;
  const blocks: string[] = [];
  let used = 0;
  for (const episode of [...episodes].reverse()) {
    const sep = blocks.length ? 1 : 0;
    let block = formatEpisode(episode, Infinity);
    if (used + sep + block.length > budget) {
      const room = budget - used - sep;
      const headLen = formatEpisode(episode, 0).length;
      if (blocks.length > 0 || room <= headLen) break;
      block = formatEpisode(episode, room - headLen - 1);
    }
    blocks.unshift(block);
    used += sep + block.length;
  }
  return blocks.join("\n");
}
