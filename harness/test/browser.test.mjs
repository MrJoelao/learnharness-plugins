import assert from "node:assert/strict";
import test from "node:test";
import { COLD_TIMEOUT, openSurface, warmUpSurface } from "../lib/browser.mjs";

const fakePage = (rejectReady) => {
  const timeouts = [];
  return {
    timeouts,
    goto: async (_url, o) => (timeouts.push(o.timeout), { status: () => 200 }),
    waitForNetworkIdle: async (o) => void timeouts.push(o.timeout),
    waitForSelector: async (_s, o) => { timeouts.push(o.timeout); if (rejectReady) throw new Error("not ready"); },
    evaluate: async () => undefined,
  };
};
const surface = { kind: "view", url: "http://x/plugins/p/panel", ready: '[data-testid="root"]' };

test("warm-up gives the first, cold-compiling visit the cold budget and never throws", async () => {
  const page = fakePage(true);
  await warmUpSurface(page, surface, "p");
  assert.ok(page.timeouts.length > 0 && page.timeouts.every((t) => t === COLD_TIMEOUT), page.timeouts.join());
});

test("measured visits keep the short settle budget and still fail when the ready selector never shows", async () => {
  const page = fakePage(true);
  await assert.rejects(openSurface(page, surface, "p"), /not ready/);
  assert.ok(page.timeouts.every((t) => t <= 60_000), page.timeouts.join());
});
