import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createSingleFlight } from "../src/core/single-flight.ts";

test("callers share the running task, and a later call starts a new one", async () => {
  const once = createSingleFlight<string, number>();
  let runs = 0;
  const run = async () => ++runs;
  assert.deepEqual(await Promise.all([once("a", run), once("a", run), once("b", run)]), [1, 1, 2]);
  assert.equal(await once("a", run), 3);
});

test("a failed task does not block the next one", async () => {
  const once = createSingleFlight<string, number>();
  await assert.rejects(once("a", async () => { throw new Error("no"); }), /no/);
  assert.equal(await once("a", async () => 1), 1);
});

test("one terminal launch per connection attempt, and only Disconnect closes other workspaces' sessions", async () => {
  const main = await readFile(new URL("../src/main.ts", import.meta.url), "utf8");
  assert.match(main, /launchOnce\(attemptSignal, /);
  assert.match(main, /\(\) => handleDisconnect\(true\)/);
  assert.match(main, /if \(!context\.signal\.aborted && disconnectOnPickerCancel\) handleDisconnect\(\);/);
  assert.equal(main.match(/term-close-connection/g)?.length, 1);
  const screen = await readFile(new URL("../src/ui/connection-manager/index.ts", import.meta.url), "utf8");
  assert.match(screen, /cm-delete-profile[\s\S]{0,200}term-close-connection/);
});
