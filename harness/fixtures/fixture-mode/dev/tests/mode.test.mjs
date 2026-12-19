import assert from "node:assert/strict";
import test from "node:test";

const { connect } = await import(process.env.LH_TESTKIT);
const seeded = process.env.LH_SCENARIO === "seeded";
const text = (page, id) => page.$eval(`[data-testid="${id}"]`, (n) => n.textContent);
const click = async (page, id) => {
  const selector = `[data-testid="${id}"] button`;
  await page.waitForSelector(selector);
  await page.click(selector);
};
const waitText = (page, id, expected) =>
  page.waitForFunction((i, e) => document.querySelector(`[data-testid="${i}"]`)?.textContent === e, {}, id, expected);

test("RPC increments the counter, notifies, and the value persists across a host restart", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  const { page } = kit;
  await kit.open("main");
  await page.waitForFunction(() => document.querySelector('[data-testid="counter-value"]')?.textContent !== "-");
  const start = Number(await text(page, "counter-value"));
  if (seeded) assert.equal(start, 5, "scenario setup should have seeded the counter through the API");
  assert.equal(await text(page, "seed-info"), "seed: initializeWorkspace");

  await click(page, "btn-increment");
  await waitText(page, "counter-value", String(start + 1));
  await waitText(page, "last-event", `event: count ${start + 1}`);
  await kit.captureEvidence("counter-incremented");

  await kit.restartAndReopen("main");
  await waitText(page, "counter-value", String(start + 1));
});

test("async operation shows a loading state and settles", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  const { page } = kit;
  await kit.open("main");
  await kit.click('[data-testid="btn-slow"] button');
  await kit.expectText('[data-testid="async-status"]', "slow: loading");
  assert.equal(await page.$eval('[data-testid="fm-root"]', (n) => n.getAttribute("aria-busy")), "true");
  await kit.expectText('[data-testid="async-status"]', "slow: done");
});

test("a failing operation surfaces its error in the UI", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  const { page } = kit;
  await kit.open("main");
  await click(page, "btn-fail");
  await page.waitForFunction(() => !document.querySelector('[data-testid="error-box"]')?.hidden);
  assert.match(await text(page, "error-box"), /Fixture failure/);
  await waitText(page, "async-status", "fail: failed");
});
