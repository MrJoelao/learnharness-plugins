/** Practical lab checks: typed model, boundary parser, read-only command gate and result evaluation. Pure. */

export type LabAssertion =
  | { kind: "stdout-contains"; text: string }
  | { kind: "stdout-equals"; text: string }
  | { kind: "stdout-matches"; pattern: string }
  | { kind: "stderr-empty" };

export type LabSourceRef = { kind: "pdf" | "document" | "episode" | "topic"; label: string };

export interface LabCheck {
  id: string;
  title: string;
  objective: string;
  /** Written up-front by the author; it is the only text ever shown after a failure. */
  hint: string;
  verificationCommand: string;
  expectedExitCode: number;
  assertions: readonly LabAssertion[];
  sourceRef?: LabSourceRef;
}

export type LabCheckOutcome =
  | { kind: "passed" }
  | { kind: "failed"; reason: "exit-code" | "assertion"; assertion?: LabAssertion["kind"]; hint: string; observedExitCode: number }
  | { kind: "error"; message: string }
  /** The target lacks a tool the command needs (exit 126/127): says nothing about the student's work. */
  | { kind: "unavailable"; tool: string | null }
  | { kind: "rejected"; reason: string };

export interface LabCheckResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const MAX_TITLE = 120;
const MAX_TEXT = 400;
const MAX_COMMAND = 300;
const MAX_ASSERTIONS = 4;
const MAX_PATTERN = 200;
const MAX_ASSERT_TEXT = 400;
const MAX_MATCH_INPUT = 12_000;
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const SOURCE_KINDS = ["pdf", "document", "episode", "topic"] as const;

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
}

/** Linear scan: true if the pattern has a backreference or a group followed by a quantifier. */
function hasUnsafeConstruct(pattern: string): boolean {
  let inClass = false;
  let closedGroup = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    const wasClosedGroup = closedGroup;
    closedGroup = false;
    if (c === "\\") {
      const next = pattern[++i];
      if (next === undefined) return false;
      if (!inClass && (/[1-9]/.test(next) || (next === "k" && pattern[i + 1] === "<"))) return true;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      continue;
    }
    if (c === "[") inClass = true;
    else if (c === ")") closedGroup = true;
    else if (wasClosedGroup && (c === "*" || c === "+" || c === "?" || c === "{")) return true;
  }
  return false;
}

/** Untrusted patterns may not quantify groups or use backreferences: both enable catastrophic backtracking. */
function safePattern(pattern: string): RegExp | null {
  if (pattern.length > MAX_PATTERN || hasUnsafeConstruct(pattern)) return null;
  try {
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

function parseAssertion(raw: unknown): LabAssertion | null {
  if (!isObj(raw)) return null;
  switch (raw.kind) {
    case "stdout-contains":
    case "stdout-equals": {
      const value = text(raw.text, MAX_ASSERT_TEXT);
      return value === null ? null : { kind: raw.kind, text: value };
    }
    case "stdout-matches": {
      const pattern = typeof raw.pattern === "string" ? raw.pattern : "";
      return pattern && safePattern(pattern) ? { kind: "stdout-matches", pattern } : null;
    }
    case "stderr-empty":
      return { kind: "stderr-empty" };
    default:
      return null;
  }
}

export function parseLabCheck(raw: unknown): LabCheck | null {
  if (!isObj(raw)) return null;
  const id = typeof raw.id === "string" && ID_PATTERN.test(raw.id) ? raw.id : null;
  const title = text(raw.title, MAX_TITLE);
  const objective = text(raw.objective, MAX_TEXT);
  const hint = text(raw.hint, MAX_TEXT);
  const verificationCommand = text(raw.verificationCommand, MAX_COMMAND);
  const code = raw.expectedExitCode ?? 0;
  if (!id || !title || !objective || !hint || !verificationCommand) return null;
  if (typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > 255) return null;

  const rawAssertions = raw.assertions ?? [];
  if (!Array.isArray(rawAssertions) || rawAssertions.length > MAX_ASSERTIONS) return null;
  const assertions: LabAssertion[] = [];
  for (const item of rawAssertions) {
    const parsed = parseAssertion(item);
    if (!parsed) return null;
    assertions.push(parsed);
  }

  const check: LabCheck = { id, title, objective, hint, verificationCommand, expectedExitCode: code, assertions };
  if (raw.sourceRef !== undefined) {
    const ref = raw.sourceRef;
    const label = isObj(ref) ? text(ref.label, MAX_TITLE) : null;
    const kind = isObj(ref) ? SOURCE_KINDS.find((candidate) => candidate === ref.kind) : undefined;
    if (!kind || !label) return null;
    check.sourceRef = { kind, label };
  }
  return check;
}

// Read-only command gate. Fail closed: anything not understood is rejected.

/** Single source of truth for the commands a lab check may run; the environment probe checks these too. */
export const LAB_CHECK_COMMANDS = [
  "test", "[", "ls", "cat", "head", "tail", "wc", "stat", "id", "whoami", "pwd", "echo", "printf", "grep", "egrep", "fgrep",
  "cut", "sort", "uniq", "tr", "readlink", "realpath", "getent", "hostname", "uname", "which", "type", "env", "printenv",
  "ss", "netstat", "ps", "df", "du", "date", "find", "ip",
] as const;
const ALLOWED_COMMANDS: ReadonlySet<string> = new Set(LAB_CHECK_COMMANDS);
const MAX_STAGES = 3;
const FORBIDDEN_CHARS = /[;&><`$\\\n\r()\0]/;
const FORBIDDEN_UNQUOTED = /[*?{}~!#]/;
const SENSITIVE_PATH =
  /(^|\/)(g?shadow|environ|id_[a-z0-9]+|\.env[^/]*|\.netrc|\.git-credentials|\.ssh|\.aws|\.gnupg|\.kube|[^/]*\.(pem|key|p12|pfx))(\/|$)/i;

type Rejected = { kind: "rejected"; reason: string };
const reject = (reason: string): Rejected => ({ kind: "rejected", reason });

interface Token {
  value: string;
  unquoted: string;
}

/** Split on unquoted `|` into stages of words. Returns null on unbalanced quotes. */
function tokenize(command: string): Token[][] | null {
  const stages: Token[][] = [[]];
  let current: Token | null = null;
  let quote: "'" | '"' | null = null;
  const flush = () => {
    if (current) stages.at(-1)?.push(current);
    current = null;
  };
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else if (current) current.value += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current ??= { value: "", unquoted: "" };
    } else if (ch === "|") {
      flush();
      stages.push([]);
    } else if (ch === " " || ch === "\t") {
      flush();
    } else {
      current ??= { value: "", unquoted: "" };
      current.value += ch;
      current.unquoted += ch;
    }
  }
  if (quote) return null;
  flush();
  return stages;
}

interface OptionSpec {
  /** Short flags that take no value; combined short flags (`-la`) are checked char by char. */
  flags: string;
  /** Short flags that take a value, attached (`-n5`) or as the next token. */
  valued?: string;
  /** Exact long flags. No abbreviations and no `--flag=value`: GNU getopt would accept `--out` for `--output`. */
  long?: readonly string[];
}

const OPTION_SPECS: Record<string, OptionSpec> = {
  ls: { flags: "alhFdRrtSAinpq1L", long: ["--all", "--color=never"] },
  cat: { flags: "nbsEeTtvA" },
  head: { flags: "qv0123456789", valued: "nc" },
  tail: { flags: "qv0123456789", valued: "nc" },
  wc: { flags: "lwcmL" },
  stat: { flags: "LtFf", valued: "c" },
  id: { flags: "ugGnrz" },
  whoami: { flags: "" },
  pwd: { flags: "LP" },
  echo: { flags: "ne" },
  printf: { flags: "" },
  grep: { flags: "ivcnlLEFwxqsHhoaPI0123456789", valued: "eABCm" },
  egrep: { flags: "ivcnlLwxqsHhoa0123456789", valued: "eABCm" },
  fgrep: { flags: "ivcnlLwxqsHhoa0123456789", valued: "eABCm" },
  cut: { flags: "s", valued: "dfcb" },
  sort: { flags: "bcdfghinrsuVMRz", valued: "kt" },
  uniq: { flags: "cdiuD", valued: "fsw" },
  tr: { flags: "dsc" },
  readlink: { flags: "fem" },
  realpath: { flags: "emsq" },
  getent: { flags: "" },
  hostname: { flags: "fsiI" },
  uname: { flags: "asnrvmpio" },
  which: { flags: "a" },
  type: { flags: "" },
  printenv: { flags: "0" },
  ss: { flags: "ltnupaoes46xrH" },
  netstat: { flags: "ltnupaeor46" },
  ps: { flags: "aexuwlfAT", valued: "o" },
  df: { flags: "hTiaPkH" },
  du: { flags: "shackxmb", valued: "d" },
  date: { flags: "uIR", valued: "dr", long: ["--utc", "--universal", "--rfc-3339=seconds"] },
};

/** `find` primaries; the value is consumed so `-size -10k` is not read as a primary. */
const FIND_FLAGS = new Set(["-H", "-L", "-P", "-a", "-o", "-and", "-or", "-not", "-print", "-true", "-false", "-empty", "-readable", "-writable", "-executable"]);
const FIND_VALUED = new Set([
  "-name", "-iname", "-type", "-perm", "-user", "-group", "-maxdepth", "-mindepth", "-newer", "-size", "-path", "-ipath",
  "-mtime", "-atime", "-ctime", "-mmin", "-amin", "-cmin", "-regex", "-iregex",
]);

function checkFindArguments(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-") || arg === "-") continue;
    if (FIND_VALUED.has(arg)) i++;
    else if (!FIND_FLAGS.has(arg)) return `find option not allowed: ${arg}`;
  }
  return null;
}

/** Returns the first disallowed option, and the operands left after values consumed by valued flags. */
function checkOptions(name: string, spec: OptionSpec, args: readonly string[]): { problem: string | null; operands: string[] } {
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (!arg.startsWith("-") || arg === "-") {
      operands.push(arg);
      continue;
    }
    if (arg.startsWith("--")) {
      if (!spec.long?.includes(arg)) return { problem: `${name} option not allowed: ${arg}`, operands };
      continue;
    }
    for (let j = 1; j < arg.length; j++) {
      const flag = arg.charAt(j);
      if (spec.valued?.includes(flag)) {
        if (j === arg.length - 1) i++;
        break;
      }
      if (!spec.flags.includes(flag)) return { problem: `${name} option not allowed: -${flag}`, operands };
    }
  }
  return { problem: null, operands };
}

function checkArguments(name: string, args: readonly string[]): string | null {
  const operands = args.filter((arg) => !arg.startsWith("-"));
  switch (name) {
    case "test":
    case "[":
      return null;
    case "find":
      return checkFindArguments(args);
    case "ip": {
      const rest = args.filter((arg) => !/^-(4|6|br|brief|s)$/.test(arg));
      const [object, verb, ...extra] = rest;
      if (!object || !["addr", "address", "route", "link"].includes(object)) return "ip object not allowed";
      return (verb === undefined || verb === "show") && extra.length === 0 ? null : "ip subcommand not allowed";
    }
    case "env":
      return args.length === 0 ? null : "env with arguments not allowed";
  }
  const spec = OPTION_SPECS[name];
  if (!spec) return `no option allowlist for ${name}`;
  const scan = checkOptions(name, spec, args);
  if (scan.problem) return scan.problem;
  switch (name) {
    case "uniq":
      return operands.length > 1 ? "uniq output file not allowed" : null;
    case "date":
      return scan.operands.some((arg) => !arg.startsWith("+")) ? "date cannot set the clock" : null;
    case "ps":
      return scan.operands.length > 0 ? "ps operands not allowed" : null;
    case "hostname":
      return operands.length > 0 ? "hostname cannot be set" : null;
    default:
      return null;
  }
}

/** The command name of each pipeline stage, as the gate sees it; empty when the command does not tokenize. */
export function pipelineCommands(command: string): string[] {
  return (tokenize(command.trim()) ?? []).flatMap((stage) => (stage[0] ? [stage[0].value] : []));
}

export function classifyReadOnlyCommand(command: string): { kind: "read-only" } | Rejected {
  const trimmed = command.trim();
  if (!trimmed) return reject("empty command");
  if (FORBIDDEN_CHARS.test(trimmed)) return reject("shell metacharacter not allowed");
  const stages = tokenize(trimmed);
  if (!stages) return reject("unbalanced quote");
  if (stages.length > MAX_STAGES) return reject("too many pipeline stages");
  for (const stage of stages) {
    const [first, ...rest] = stage;
    if (!first) return reject("empty pipeline stage");
    for (const token of stage) {
      if (FORBIDDEN_UNQUOTED.test(token.unquoted)) return reject("expansion not allowed");
      if (/[[\]]/.test(token.unquoted) && token.value !== "[" && token.value !== "]") return reject("expansion not allowed");
      if (SENSITIVE_PATH.test(token.value)) return reject("sensitive path");
    }
    if (first.unquoted !== first.value || !ALLOWED_COMMANDS.has(first.value)) return reject(`command not allowed: ${first.value}`);
    const problem = checkArguments(first.value, rest.map((token) => token.value));
    if (problem) return reject(problem);
  }
  return { kind: "read-only" };
}

/** Runs a vetted pattern against text. The backend swaps in a time-bounded implementation. */
export type RegexMatcher = (pattern: RegExp, text: string) => boolean;

const directMatch: RegexMatcher = (pattern, text) => pattern.test(text);

function assertionHolds(assertion: LabAssertion, result: LabCheckResult, matches: RegexMatcher): boolean {
  switch (assertion.kind) {
    case "stdout-contains":
      return result.stdout.includes(assertion.text);
    case "stdout-equals":
      return result.stdout.trim() === assertion.text.trim();
    case "stdout-matches":
      const pattern = safePattern(assertion.pattern);
      return pattern !== null && matches(pattern, result.stdout.slice(0, MAX_MATCH_INPUT));
    case "stderr-empty":
      return result.stderr.trim() === "";
  }
}

const NOT_FOUND_PATTERNS = [
  /(?:^|\s)([\w./+[-]+): (?:command )?not found/m,
  /exec: "([\w./+[-]+)": executable file not found/,
];

/** Best effort: the tool named in a shell or `docker exec` "not found" message, if it is one the gate knows. */
function missingTool(stderr: string): string | null {
  for (const pattern of NOT_FOUND_PATTERNS) {
    const name = pattern.exec(stderr)?.[1]?.split("/").at(-1);
    if (name && (ALLOWED_COMMANDS.has(name) || name === "sh")) return name;
  }
  return null;
}

export function evaluateLabCheck(check: LabCheck, result: LabCheckResult, matches: RegexMatcher = directMatch): LabCheckOutcome {
  if (result.exitCode < 0) return { kind: "error", message: "The verification command could not be run on the target." };
  if ((result.exitCode === 126 || result.exitCode === 127) && result.exitCode !== check.expectedExitCode) {
    return { kind: "unavailable", tool: missingTool(result.stderr) };
  }
  if (result.exitCode !== check.expectedExitCode) {
    return { kind: "failed", reason: "exit-code", hint: check.hint, observedExitCode: result.exitCode };
  }
  const broken = check.assertions.find((assertion) => !assertionHolds(assertion, result, matches));
  if (broken) {
    return { kind: "failed", reason: "assertion", assertion: broken.kind, hint: check.hint, observedExitCode: result.exitCode };
  }
  return { kind: "passed" };
}
