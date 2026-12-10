import assert from "node:assert/strict";
import { test } from "node:test";
import { createTerminalObserver, formatStuckHint } from "../src/core/terminal-observer.ts";
import type { TerminalEpisode } from "../src/core/terminal-episodes.ts";

const NOW = 1_000_000;

function done(
  id: string,
  command: string | null,
  exitCode: number | null,
  endedAt: number,
  outputExcerpt = "",
): TerminalEpisode {
  return { id, command, cwd: null, exitCode, startedAt: endedAt - 10, endedAt, outputExcerpt, source: "osc133" };
}

function running(id: string, command: string | null, outputExcerpt = ""): TerminalEpisode {
  return { id, command, cwd: null, exitCode: null, startedAt: NOW - 10, endedAt: null, outputExcerpt, source: "heuristic" };
}

test("a streak of different failing commands yields an unnamed streak signal", () => {
  const obs = createTerminalObserver();
  const eps = [
    done("1", "make a", 1, NOW - 300),
    done("2", "make b", 2, NOW - 200),
    done("3", "make c", 1, NOW - 100),
  ];
  const sig = obs.evaluate(eps, NOW);
  assert.deepEqual(sig, {
    kind: "repeated-failure",
    command: null,
    pattern: null,
    episodeId: "3",
    key: "repeated-failure:streak",
  });
  obs.dismiss("repeated-failure:streak", NOW);
  assert.equal(obs.evaluate([...eps, done("4", "make d", 1, NOW + 50)], NOW + 100), null);
});

test("the same command failing twice yields a named signal with a stable key", () => {
  const sig = createTerminalObserver().evaluate([done("1", "make", 2, NOW - 200), done("2", "make", 2, NOW - 100)], NOW);
  assert.equal(sig?.command, "make");
  assert.equal(sig?.key, "repeated-failure:make");
});

test("grep/test no-match exit 1 is not a failure", () => {
  const eps = [
    done("1", "grep foo file", 1, NOW - 300),
    done("2", "sudo grep foo file", 1, NOW - 200),
    done("3", "test -f x", 1, NOW - 100),
  ];
  assert.equal(createTerminalObserver().evaluate(eps, NOW), null);
});

test("grep with a real error exit code still counts", () => {
  const eps = [done("1", "grep foo nofile", 2, NOW - 200), done("2", "grep foo nofile", 2, NOW - 100)];
  assert.equal(createTerminalObserver().evaluate(eps, NOW)?.key, "repeated-failure:grep foo nofile");
});

test("Ctrl+C (130) and Ctrl+Z (148) are not failures", () => {
  const eps = [done("1", "sleep 9", 130, NOW - 300), done("2", "sleep 9", 130, NOW - 200), done("3", "sleep 9", 148, NOW - 100)];
  assert.equal(createTerminalObserver().evaluate(eps, NOW), null);
});

test("two failures of different commands do not trigger", () => {
  const obs = createTerminalObserver();
  const eps = [done("1", "make a", 1, NOW - 200), done("2", "make b", 2, NOW - 100)];
  assert.equal(obs.evaluate(eps, NOW), null);
});

test("the same command failing twice triggers, comparing trimmed text", () => {
  const obs = createTerminalObserver();
  const eps = [done("1", "npm test", 1, NOW - 200), done("2", "  npm test  ", 1, NOW - 100)];
  const sig = obs.evaluate(eps, NOW);
  assert.equal(sig?.kind, "repeated-failure");
  assert.equal(sig?.command, "npm test");
  assert.equal(sig?.episodeId, "2");
});

test("a successful latest command clears the failure streak", () => {
  const obs = createTerminalObserver();
  const eps = [
    done("1", "make a", 1, NOW - 300),
    done("2", "make b", 1, NOW - 200),
    done("3", "make c", 1, NOW - 150),
    done("4", "make c", 0, NOW - 100),
  ];
  assert.equal(obs.evaluate(eps, NOW), null);
});

test("a recurring error pattern in the latest episode triggers", () => {
  const obs = createTerminalObserver();
  const eps = [
    done("1", "ssh host", null, NOW - 200, "root@host: Permission denied (publickey)."),
    done("2", "ssh host", null, NOW - 100, "PERMISSION DENIED again"),
  ];
  const sig = obs.evaluate(eps, NOW);
  assert.equal(sig?.kind, "error-pattern");
  assert.equal(sig?.pattern, "Permission denied");
  assert.equal(sig?.episodeId, "2");
  assert.equal(sig?.key, "error-pattern:Permission denied");
});

test("a single error-pattern occurrence does not trigger", () => {
  const obs = createTerminalObserver();
  const eps = [
    done("1", "cat /nope", null, NOW - 200, "cat: /nope: No such file or directory"),
    done("2", "ls", null, NOW - 100, "ok"),
  ];
  assert.equal(obs.evaluate(eps, NOW), null);
});

test("repeated-failure takes priority over error-pattern", () => {
  const obs = createTerminalObserver();
  const eps = [
    done("1", "a", 1, NOW - 300, "syntax error"),
    done("2", "b", 1, NOW - 200, "syntax error"),
    done("3", "c", 1, NOW - 100, "syntax error"),
  ];
  assert.equal(obs.evaluate(eps, NOW)?.kind, "repeated-failure");
});

test("all-success history and running episodes never trigger", () => {
  const obs = createTerminalObserver();
  const successes = [done("1", "ls", 0, NOW - 200), done("2", "pwd", 0, NOW - 100)];
  assert.equal(obs.evaluate(successes, NOW), null);

  const withRunning = [
    done("1", "ssh host", null, NOW - 200, "Connection refused"),
    running("2", "ssh host", "Connection refused"),
  ];
  assert.equal(obs.evaluate(withRunning, NOW), null);
});

test("cooldown suppresses a repeated signal until cooldownMs has passed", () => {
  const obs = createTerminalObserver({ cooldownMs: 1_000 });
  const eps = [
    done("1", "a", 1, NOW - 300),
    done("2", "b", 1, NOW - 200),
    done("3", "c", 1, NOW - 100),
  ];
  assert.equal(obs.evaluate(eps, NOW)?.key, "repeated-failure:streak");
  assert.equal(obs.evaluate(eps, NOW + 999), null);
  assert.equal(obs.evaluate(eps, NOW + 1_000)?.key, "repeated-failure:streak");
});

test("dismiss suppresses the key for cooldownMs", () => {
  const obs = createTerminalObserver({ cooldownMs: 1_000 });
  const eps = [done("1", "ssh host", null, NOW - 200, "Connection refused"), done("2", "ssh host", null, NOW - 100, "Connection refused")];
  obs.dismiss("error-pattern:Connection refused", NOW);
  assert.equal(obs.evaluate(eps, NOW + 500), null);
  assert.equal(obs.evaluate(eps, NOW + 1_000)?.key, "error-pattern:Connection refused");
});

test("episodes outside the window are ignored", () => {
  const obs = createTerminalObserver({ windowMs: 1_000 });
  const eps = [
    done("1", "a", 1, NOW - 5_000),
    done("2", "b", 1, NOW - 4_000),
    done("3", "c", 1, NOW - 3_000),
  ];
  assert.equal(obs.evaluate(eps, NOW), null);
});

test("formatStuckHint builds a plain reason and a prompt for a command and for a bare pattern", () => {
  const cmd = formatStuckHint({ kind: "repeated-failure", command: "npm test", pattern: null, episodeId: "1", key: "k" });
  assert.equal(cmd.reason, "Errore ricorrente su «npm test»");
  assert.equal(cmd.prompt, "Sono bloccato: il comando `npm test` continua a fallire. Dammi un indizio.");
  const streak = formatStuckHint({ kind: "repeated-failure", command: null, pattern: null, episodeId: "1", key: "repeated-failure:streak" });
  assert.equal(streak.reason, "Diversi comandi falliti di fila");
  assert.equal(streak.prompt, "Sono bloccato: diversi comandi di fila stanno fallendo. Dammi un indizio.");
  const pat = formatStuckHint({ kind: "error-pattern", command: null, pattern: "Permission denied", episodeId: "2", key: "k2" });
  assert.equal(pat.reason, "Errore ricorrente: Permission denied");
  assert.match(pat.prompt, /Permission denied/);
});

test("formatStuckHint reasons are display text: no markdown backticks and no call to action", () => {
  const signals = [
    { kind: "repeated-failure", command: "npm test", pattern: null, episodeId: "1", key: "k" },
    { kind: "repeated-failure", command: null, pattern: null, episodeId: "1", key: "s" },
    { kind: "error-pattern", command: null, pattern: "Permission denied", episodeId: "2", key: "p" },
  ] as const;
  for (const signal of signals) {
    const { reason } = formatStuckHint(signal);
    assert.doesNotMatch(reason, /`/);
    assert.doesNotMatch(reason, /Chiedi un indizio/);
  }
});

test("a success between two failures of the same command breaks the repeat", () => {
  const eps = [done("1", "make", 2, NOW - 400), done("2", "ls", 0, NOW - 300), done("3", "make", 2, NOW - 200)];
  assert.equal(createTerminalObserver().evaluate(eps, NOW), null);
});
