import assert from "node:assert/strict";
import test from "node:test";

const { connect } = await import(process.env.LH_TESTKIT);

test("host dialog opens and closes with the keyboard, focus returns to the trigger", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  const { page } = kit;
  await kit.open("panel");

  const trigger = '[data-testid="fv-slot"] button';
  await page.waitForSelector(trigger);
  await page.focus(trigger);
  await page.keyboard.press("Enter");
  await page.waitForSelector('[role="dialog"]');
  await page.waitForSelector('[data-testid="fv-dialog-body"]');
  assert.equal(await page.$eval('[data-testid="fv-status"]', (n) => n.textContent), "dialog: open");
  await kit.captureEvidence("dialog-open");

  await page.keyboard.press("Escape");
  await page.waitForSelector('[role="dialog"]', { hidden: true });
  assert.equal(await page.$eval('[data-testid="fv-status"]', (n) => n.textContent), "dialog: closed");
  const focusReturned = await page.evaluate((sel) => document.querySelector(sel)?.contains(document.activeElement) ?? false, '[data-testid="fv-slot"]');
  assert.ok(focusReturned, "focus did not return to the host button that opened the dialog");
});

test("settings surface renders the plugin's settings body", async (t) => {
  const kit = await connect();
  t.after(() => kit.close());
  await kit.open("prefs");
  await kit.page.waitForSelector('[data-testid="fv-settings"]');
});
