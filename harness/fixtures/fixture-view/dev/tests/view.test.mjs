import assert from "node:assert/strict";
import test from "node:test";

const { connect } = await import(process.env.LH_TESTKIT);

test("dialog contract: opens from the keyboard, focus moves in, Escape closes, focus returns", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  await kit.open("panel");
  await kit.checkDialog({ trigger: '[data-testid="fv-slot"] button', returnTo: '[data-testid="fv-slot"]' });
  await kit.expectText('[data-testid="fv-status"]', "dialog: closed");
  await kit.captureEvidence("dialog-closed");
});

test("form validation: empty submit is invalid with a message, a value saves", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  await kit.open("panel");
  await kit.click(".fv-submit");
  assert.deepEqual(await kit.validation("#fv-name"), { invalid: true, message: "Name is required" });
  await kit.fill("#fv-name", "Ada");
  await kit.click(".fv-submit");
  await kit.expectText('[data-testid="fv-result"]', "saved: Ada");
  assert.equal((await kit.validation("#fv-name")).invalid, false);
  await kit.expectHidden(".fv-error");
});

test("plugin-owned layout and accessibility are clean on the current page", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  await kit.open("panel");
  await kit.setViewport("small");
  const { layout, a11y } = await kit.audit("panel");
  assert.deepEqual(layout.plugin, []);
  assert.deepEqual(a11y.blocking, []);
});

test("settings surface renders the plugin's settings body", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  await kit.open("prefs");
  await kit.page.waitForSelector('[data-testid="fv-settings"]');
});
