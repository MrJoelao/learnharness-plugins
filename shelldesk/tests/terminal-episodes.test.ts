import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createTerminalEpisodeStore,
  createTerminalEpisodeTracker,
  formatEpisodesForPrompt,
  type TerminalEpisode,
} from "../src/core/terminal-episodes.ts";

const ESC = "\x1b";
const BEL = "\x07";
const ST = `${ESC}\\`;
const mark = (body: string, term = BEL) => `${ESC}]${body}${term}`;

function clockTracker(opts: { maxEpisodes?: number; maxExcerptChars?: number } = {}) {
  let t = 1000;
  return createTerminalEpisodeTracker({ ...opts, now: () => t++ });
}

function cycle(command: string, output: string, code: number, term = BEL): string {
  return mark("133;A", term) + "$ " + mark("133;B", term) + command + mark("133;C", term) + output + mark(`133;D;${code}`, term);
}

test("OSC 133 full cycle with exit code (BEL and ST)", () => {
  for (const term of [BEL, ST]) {
    const tr = clockTracker();
    tr.ingestOutput(cycle("ls -la", "a\r\nb\r\n", 2, term));
    const ep = tr.episodes()[0]!;
    assert.equal(tr.episodes().length, 1);
    assert.equal(ep.command, "ls -la");
    assert.equal(ep.exitCode, 2);
    assert.equal(ep.outputExcerpt, "a\nb\n");
    assert.equal(ep.source, "osc133");
    assert.notEqual(ep.endedAt, null);
  }
});

test("running episode has null exit/endedAt; D without code gives null exit", () => {
  const tr = clockTracker();
  tr.ingestOutput(mark("133;B") + "sleep 5" + mark("133;C") + "tick");
  assert.equal(tr.episodes()[0]!.endedAt, null);
  assert.equal(tr.episodes()[0]!.outputExcerpt, "tick");
  tr.ingestOutput(mark("133;D"));
  assert.equal(tr.episodes()[0]!.exitCode, null);
  assert.notEqual(tr.episodes()[0]!.endedAt, null);
});

test("sequences split across chunks at every position", () => {
  const stream = mark("7;file://host/tmp/x") + cycle("echo hi", "\x1b[31mhi\x1b[0m\r\n", 0);
  for (let cut = 1; cut < stream.length; cut++) {
    const tr = clockTracker();
    tr.ingestOutput(stream.slice(0, cut));
    tr.ingestOutput(stream.slice(cut));
    const eps = tr.episodes();
    assert.equal(eps.length, 1, `cut ${cut}`);
    assert.equal(eps[0]!.command, "echo hi", `cut ${cut}`);
    assert.equal(eps[0]!.exitCode, 0, `cut ${cut}`);
    assert.equal(eps[0]!.outputExcerpt, "hi\n", `cut ${cut}`);
    assert.equal(eps[0]!.cwd, "/tmp/x", `cut ${cut}`);
  }
});

test("OSC 7 cwd with percent-encoding, recorded per episode", () => {
  const tr = clockTracker();
  assert.equal(tr.currentCwd(), null);
  tr.ingestOutput(mark("7;file://myhost/home/joel/My%20Docs/caf%C3%A9"));
  assert.equal(tr.currentCwd(), "/home/joel/My Docs/café");
  tr.ingestOutput(cycle("pwd", "x\n", 0));
  assert.equal(tr.episodes()[0]!.cwd, "/home/joel/My Docs/café");
});

test("OSC 633;E supplies command text", () => {
  const tr = clockTracker();
  tr.ingestOutput(mark("133;B") + "garbled" + mark("633;E;echo a\\x3bb") + mark("133;C") + "a\nb\n" + mark("133;D;0"));
  assert.equal(tr.episodes()[0]!.command, "echo a;b");
});

test("OSC 133 command text handles backspace and ANSI", () => {
  const tr = clockTracker();
  tr.ingestOutput(mark("133;B") + "lss\b\x1b[K -l" + mark("133;C") + mark("133;D;0"));
  assert.equal(tr.episodes()[0]!.command, "ls -l");
});

test("heuristic fallback with backspace, arrows, and output excerpt", () => {
  const tr = clockTracker();
  tr.ingestInput("ecno\x7f\x7fho hi\r");
  tr.ingestOutput("echo hi\r\nhi\r\n");
  tr.ingestInput("\x1b[A\x1b[Dpwd\r");
  tr.ingestOutput("/tmp\r\n");
  tr.ingestInput("\r");
  const eps = tr.episodes();
  assert.equal(eps.length, 2);
  assert.equal(eps[0]!.command, "echo hi");
  assert.equal(eps[0]!.source, "heuristic");
  assert.equal(eps[0]!.exitCode, null);
  assert.ok(eps[0]!.outputExcerpt.includes("hi"));
  assert.notEqual(eps[0]!.endedAt, null);
  assert.equal(eps[1]!.command, "pwd");
  assert.equal(eps[1]!.outputExcerpt.trim().endsWith("/tmp"), true);
  assert.equal(eps[1]!.endedAt, null);
});

test("heuristic stops once OSC 133 is seen", () => {
  const tr = clockTracker();
  tr.ingestInput("ls\r");
  tr.ingestOutput(mark("133;A") + mark("133;B"));
  tr.ingestInput("pwd\r");
  assert.equal(tr.episodes().length, 1);
  assert.notEqual(tr.episodes()[0]!.endedAt, null);
  tr.ingestOutput(cycle("pwd", "/\n", 0));
  assert.equal(tr.episodes().length, 2);
  assert.equal(tr.episodes()[1]!.source, "osc133");
});

test("ANSI/control stripping in excerpt, tail limited", () => {
  const tr = clockTracker({ maxExcerptChars: 10 });
  tr.ingestOutput(mark("133;B") + "x" + mark("133;C") + "\x1b[1;32mgreen\x1b[0m\x00\x08\tend\r\n0123456789ABCDEF" + mark("133;D;0"));
  assert.equal(tr.episodes()[0]!.outputExcerpt, "6789ABCDEF");
  const tr2 = clockTracker();
  tr2.ingestOutput(mark("133;B") + "x" + mark("133;C") + "\x1b[1;32mgreen\x1b[0m\x00\tend\r\n" + mark("0;title") + mark("133;D;0"));
  assert.equal(tr2.episodes()[0]!.outputExcerpt, "green\tend\n");
});

test("secrets are redacted in excerpt", () => {
  const tr = clockTracker();
  tr.ingestOutput(cycle("env", "DB_PASSWORD=hunter2\nkey ghp_abcdefghijklmnopqrstuvwxyz0123\n", 0));
  const ex = tr.episodes()[0]!.outputExcerpt;
  assert.ok(!ex.includes("hunter2"));
  assert.ok(!ex.includes("ghp_abcdef"));
  assert.ok(ex.includes("[REDACTED"));
  const tr2 = clockTracker();
  tr2.ingestOutput(mark("133;B") + "x" + mark("133;C") + "password=hunter2");
  assert.ok(!tr2.episodes()[0]!.outputExcerpt.includes("hunter2"));
});

test("ring buffer keeps only the last maxEpisodes", () => {
  const tr = clockTracker({ maxEpisodes: 3 });
  for (let i = 0; i < 6; i++) tr.ingestOutput(cycle(`c${i}`, `o${i}\n`, 0));
  assert.deepEqual(tr.episodes().map((e) => e.command), ["c3", "c4", "c5"]);
});

test("store keys trackers by session", () => {
  const store = createTerminalEpisodeStore();
  const a = store.get("s1");
  assert.equal(store.get("s1"), a);
  assert.notEqual(store.get("s2"), a);
  store.delete("s1");
  assert.notEqual(store.get("s1"), a);
});

const ep = (over: Partial<TerminalEpisode>): TerminalEpisode => ({
  id: "e", command: "ls", cwd: "/tmp", exitCode: 0, startedAt: 1, endedAt: 2, outputExcerpt: "out", source: "osc133", ...over,
});

test("formatter renders status and respects budget, newest first", () => {
  const text = formatEpisodesForPrompt([
    ep({ id: "1", command: "old", outputExcerpt: "O".repeat(300) }),
    ep({ id: "2", command: "bad", exitCode: 1, outputExcerpt: "boom" }),
    ep({ id: "3", command: "run", exitCode: null, endedAt: null, outputExcerpt: "" }),
    ep({ id: "4", command: "heur", exitCode: null, cwd: null, source: "heuristic" }),
  ]);
  assert.ok(text.includes("$ bad  [cwd: /tmp] [exit: 1]\nboom"));
  assert.ok(text.includes("$ run  [cwd: /tmp] [exit: running]"));
  assert.ok(text.includes("$ heur  [exit: unknown]"));
  const small = formatEpisodesForPrompt([
    ep({ command: "old", outputExcerpt: "O".repeat(300) }),
    ep({ command: "new", outputExcerpt: "N".repeat(50) }),
  ], { maxChars: 120 });
  assert.ok(small.length <= 120);
  assert.ok(small.includes("$ new"));
  assert.ok(!small.includes("$ old"));
  assert.equal(formatEpisodesForPrompt([]), "");
});

test("heuristic: text typed at a password prompt is discarded, not recorded", () => {
  for (const prompt of ["[sudo] password for joel: ", "Enter passphrase for key '/home/j/.ssh/id': ", "joel@host's password: "]) {
    const tr = clockTracker();
    tr.ingestInput("sudo ls\r");
    tr.ingestOutput("sudo ls\r\n" + prompt);
    tr.ingestInput("hunter2\r");
    tr.ingestOutput("\r\nfile\r\n");
    assert.deepEqual(tr.episodes().map((e) => e.command), ["sudo ls"]);
    tr.ingestInput("pwd\r");
    assert.deepEqual(tr.episodes().map((e) => e.command), ["sudo ls", "pwd"]);
  }
});

test("OSC 133: text typed while a command runs is never recorded as a command", () => {
  const tr = clockTracker();
  tr.ingestOutput(mark("133;A") + mark("133;B") + "sudo ls" + mark("133;C") + "[sudo] password for joel: ");
  tr.ingestInput("hunter2\r");
  tr.ingestOutput("\r\nok\r\n" + mark("133;D;0"));
  const eps = tr.episodes();
  assert.deepEqual(eps.map((e) => e.command), ["sudo ls"]);
  assert.ok(!JSON.stringify(eps).includes("hunter2"));
});

test("an unterminated oversized OSC is discarded until its terminator and does not leak as text", () => {
  const tr = clockTracker();
  tr.ingestInput("ls\r");
  tr.ingestOutput(`${ESC}]0;` + "a".repeat(10_000));
  tr.ingestOutput("b".repeat(5_000));
  tr.ingestOutput(BEL + "visible\r\n");
  assert.equal(tr.episodes()[0]!.outputExcerpt, "visible\n");
});

test("a PEM block whose head would be cut by the raw buffer is still redacted", () => {
  const tr = clockTracker({ maxExcerptChars: 100 });
  tr.ingestInput("cat key\r");
  const body = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n".repeat(5);
  tr.ingestOutput(`-----BEGIN RSA PRIVATE KEY-----\n${body}-----END RSA PRIVATE KEY-----\nafter\n`);
  const out = tr.episodes()[0]!.outputExcerpt;
  assert.doesNotMatch(out, /QUJDREVG/);
  assert.match(out, /after/);
});

test("a PEM block longer than the buffer has its orphan tail redacted", () => {
  const tr = clockTracker({ maxExcerptChars: 100 });
  tr.ingestInput("cat key\r");
  const body = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=\n".repeat(40);
  tr.ingestOutput(`-----BEGIN RSA PRIVATE KEY-----\n${body}-----END RSA PRIVATE KEY-----\nafter\n`);
  const out = tr.episodes()[0]!.outputExcerpt;
  assert.doesNotMatch(out, /QUJDREVG/);
  assert.match(out, /after/);
});

test("open episode excerpt reflects output received after a previous episodes() call", () => {
  const tr = clockTracker();
  tr.ingestInput("ls\r");
  tr.ingestOutput("one\r\n");
  assert.equal(tr.episodes()[0]!.outputExcerpt, "one\n");
  tr.ingestOutput("two\r\n");
  assert.equal(tr.episodes()[0]!.outputExcerpt, "one\ntwo\n");
});

test("a D-only marker closes the heuristic episode with its exit code", () => {
  const t = clockTracker();
  t.ingestInput("ls /nope\r");
  t.ingestOutput("ls: cannot access\r\n");
  t.ingestOutput(mark("133;D;2"));
  const [ep] = t.episodes();
  assert.equal(ep?.command, "ls /nope");
  assert.equal(ep?.exitCode, 2);
  assert.notEqual(ep?.endedAt, null);
  assert.equal(ep?.source, "heuristic");
  t.ingestInput("echo hi\r");
  assert.equal(t.episodes().length, 2);
});

test("a D marker without an open episode is a no-op", () => {
  const t = clockTracker();
  t.ingestOutput(mark("133;D;0"));
  assert.equal(t.episodes().length, 0);
  t.ingestInput("true\r");
  t.ingestOutput(mark("133;D;0"));
  t.ingestOutput(mark("133;D;0"));
  assert.equal(t.episodes().length, 1);
});

test("B or C markers still switch to full OSC mode", () => {
  const t = clockTracker();
  t.ingestInput("a\r");
  t.ingestOutput(mark("133;D;0"));
  t.ingestOutput(mark("133;A") + mark("133;B"));
  t.ingestInput("b\r");
  assert.equal(t.episodes().length, 1);
  t.ingestOutput(mark("133;C") + "out" + mark("133;D;3"));
  const last = t.episodes().at(-1);
  assert.equal(last?.source, "osc133");
  assert.equal(last?.exitCode, 3);
});

test("three heuristic failures with D markers trigger repeated-failure", async () => {
  const { createTerminalObserver } = await import("../src/core/terminal-observer.ts");
  const t = clockTracker();
  for (const c of ["a", "b", "c"]) {
    t.ingestInput(`${c}\r`);
    t.ingestOutput(mark("133;D;1"));
  }
  const signal = createTerminalObserver().evaluate(t.episodes(), 1100);
  assert.equal(signal?.kind, "repeated-failure");
});

test("version bumps when an episode starts or finishes, not on plain output", () => {
  const tr = clockTracker();
  assert.equal(tr.version(), 0);
  tr.ingestOutput(mark("133;A") + mark("133;B") + "ls" + mark("133;C"));
  const started = tr.version();
  assert.ok(started > 0);
  tr.ingestOutput("more output\r\n");
  assert.equal(tr.version(), started);
  tr.ingestOutput(mark("133;D;0"));
  assert.ok(tr.version() > started);
});
