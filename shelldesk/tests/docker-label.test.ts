import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_DOCKER_ENDPOINT, dockerTargetLabel } from "../src/core/connection-logic.ts";

test("a Docker profile is labelled with the daemon the CLI will actually use", () => {
  const custom = "unix:///run/user/1000/docker.sock";
  assert.equal(dockerTargetLabel({ endpoint: DEFAULT_DOCKER_ENDPOINT }), "Predefinito della CLI Docker");
  assert.equal(dockerTargetLabel({ endpoint: DEFAULT_DOCKER_ENDPOINT, contextName: "  " }), "Predefinito della CLI Docker");
  assert.equal(dockerTargetLabel({ endpoint: DEFAULT_DOCKER_ENDPOINT, contextName: " remoto " }), "remoto");
  assert.equal(dockerTargetLabel({ endpoint: custom }), custom);
  assert.equal(dockerTargetLabel({ endpoint: DEFAULT_DOCKER_ENDPOINT, contextName: "remoto" }), "remoto");
  assert.equal(dockerTargetLabel({ endpoint: custom, contextName: "remoto" }), `remoto · ${custom}`);
});
