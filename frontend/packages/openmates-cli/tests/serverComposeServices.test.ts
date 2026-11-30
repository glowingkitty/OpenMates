// contract-test-file: tooling
// Guards the self-host start path against CLI/image release skew: the stable
// image channel can trail the npm CLI, so the installed Compose file may lack a
// service the CLI knows. Starting must skip it instead of aborting.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { composeDefinedServices, partitionDefinedServices } from "../src/serverPlanning.ts";

const OLDER_RELEASE_COMPOSE = [
  "name: openmates",
  "x-common: &common",
  "  restart: unless-stopped",
  "services:",
  "  api:",
  "    image: ghcr.io/example/openmates-api:v0.31.0",
  "    environment:",
  "      nested-key: value",
  "  app-ai-worker:",
  "    <<: *common",
  "volumes:",
  "  cms-data:",
  "",
].join("\n");

describe("self-host Compose service selection", () => {
  it("reads only top-level service names", () => {
    assert.deepEqual([...composeDefinedServices([OLDER_RELEASE_COMPOSE])].sort(), ["api", "app-ai-worker"]);
  });

  it("skips default services the installed release does not define", () => {
    const defined = composeDefinedServices([OLDER_RELEASE_COMPOSE]);
    const result = partitionDefinedServices(["api", "app-ai-worker", "app-ai-routing-worker"], defined);
    assert.deepEqual(result.kept, ["api", "app-ai-worker"]);
    assert.deepEqual(result.missing, ["app-ai-routing-worker"]);
  });

  it("keeps the full list when no Compose file could be read", () => {
    const result = partitionDefinedServices(["api", "webapp"], new Set());
    assert.deepEqual(result, { kept: ["api", "webapp"], missing: [] });
  });
});
