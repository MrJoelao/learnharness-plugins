import assert from "node:assert/strict";
import { test } from "node:test";
import { filterModels } from "../src/core/model-search.ts";

const models = [
  { provider: "anthropic", id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
  { provider: "anthropic", id: "claude-haiku-5-5" },
  { provider: "openai", id: "gpt-5", name: "GPT 5" },
];

test("empty query keeps every model in order", () => {
  assert.deepEqual(filterModels(models, "  "), models);
});

test("matches name, id and provider across separators", () => {
  assert.deepEqual(filterModels(models, "sonnet 5.5"), [models[0]]);
  assert.deepEqual(filterModels(models, "haiku"), [models[1]]);
  assert.deepEqual(filterModels(models, "openai"), [models[2]]);
});

test("every word must match", () => {
  assert.deepEqual(filterModels(models, "claude gpt"), []);
});
