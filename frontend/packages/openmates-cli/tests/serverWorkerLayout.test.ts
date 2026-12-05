// contract-test-file: tooling
// Guards the Lite/Standard worker layout of `openmates server start`: auto selection from
// Docker memory, explicit override, persisted mode reuse, service lists and old-compose fallback.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  detectWorkerMode,
  missingChatServices,
  recordWorkerLayoutStart,
  resolveWorkerLayout,
  selectLayoutServices,
  retiredServices,
  tracingEnvValue,
  WORKER_MODE_STATE,
  type ResolveWorkerLayoutInput,
} from "../src/serverWorkerLayout.ts";

const GB = 1_000_000_000;
const withLite = new Set(["api", "lite-interactive-worker", "lite-background-worker", "app-ai-worker"]);
const defaults = ["api", "cms", "app-ai-worker", "task-worker", "app-images-worker", "openobserve", "prometheus", "webapp"];

function input(overrides: Partial<ResolveWorkerLayoutInput> = {}): ResolveWorkerLayoutInput {
  return {
    role: "core",
    installPath: mkdtempSync(join(tmpdir(), "om-layout-")),
    officialCloud: false,
    definedServices: withLite,
    env: () => "",
    requested: undefined,
    starting: true,
    dockerMemoryBytes: () => 8 * GB,
    ...overrides,
  };
}

describe("worker layout selection", () => {
  it("selects Standard at 16 GB and Lite below", () => {
    assert.equal(detectWorkerMode(15_999_999_999), "lite");
    assert.equal(detectWorkerMode(16 * GB), "standard");
  });

  it("auto picks Lite at 8 GB and Standard at 32 GB and explains it", () => {
    const lite = resolveWorkerLayout(input())!;
    assert.equal(lite.mode, "lite");
    assert.equal(lite.explanation, "Worker mode: Lite (Docker has 8.0 GB; Standard needs 16 GB)");
    const standard = resolveWorkerLayout(input({ dockerMemoryBytes: () => 32 * GB }))!;
    assert.equal(standard.mode, "standard");
    assert.match(standard.explanation!, /^Worker mode: Standard/);
  });

  it("explicit mode overrides memory and skips the Docker query", () => {
    const layout = resolveWorkerLayout(input({ requested: "standard", dockerMemoryBytes: () => { throw new Error("no query"); } }))!;
    assert.equal(layout.mode, "standard");
    assert.equal(resolveWorkerLayout(input({ requested: "lite", dockerMemoryBytes: () => 64 * GB }))!.mode, "lite");
    assert.throws(() => resolveWorkerLayout(input({ requested: "huge" })), /auto, lite, or standard/);
  });

  it("reuses the persisted mode for non-start commands", () => {
    const base = input();
    recordWorkerLayoutStart(base.installPath, resolveWorkerLayout(base)!, () => {});
    assert.equal(readFileSync(join(base.installPath, WORKER_MODE_STATE), "utf-8"), "lite");
    const later = resolveWorkerLayout({ ...base, starting: false, dockerMemoryBytes: () => { throw new Error("no query"); } })!;
    assert.equal(later.mode, "lite");
    assert.deepEqual(later.active, ["lite-interactive-worker", "lite-background-worker"]);
  });
});

describe("worker layout services", () => {
  it("Lite replaces every legacy and grouped worker and drops optional monitoring", () => {
    const layout = resolveWorkerLayout(input())!;
    const services = selectLayoutServices(layout, defaults, true);
    assert.deepEqual(services, ["api", "cms", "webapp", "lite-interactive-worker", "lite-background-worker"]);
    assert.ok(retiredServices(layout, true).includes("app-ai-worker"));
    assert.ok(retiredServices(layout, true).includes("openobserve"));
    assert.ok(selectLayoutServices(layout, defaults, false).includes("openobserve"));
  });

  it("Standard starts the four grouped workers instead of the legacy ones", () => {
    const layout = resolveWorkerLayout(input({ dockerMemoryBytes: () => 32 * GB }))!;
    assert.deepEqual(layout.active, ["interactive-worker", "background-worker", "user-work-worker", "heavy-worker"]);
    const services = selectLayoutServices(layout, defaults, true);
    assert.ok(!services.includes("app-ai-worker") && !services.includes("task-worker"));
    assert.ok(services.includes("openobserve"));
    assert.ok(layout.inactive.includes("lite-interactive-worker"));
  });

  it("falls back to today's behavior for an old compose file", () => {
    const old = input({ definedServices: new Set(["api", "app-ai-worker"]) });
    assert.equal(resolveWorkerLayout(old), null);
    assert.throws(() => resolveWorkerLayout({ ...old, requested: "lite" }), /Update the installation/);
    assert.equal(resolveWorkerLayout(input({ role: "upload" })), null);
  });

  it("accepts the Lite layout as chat-capable", () => {
    assert.deepEqual(missingChatServices(new Set(["lite-interactive-worker"])), []);
    assert.deepEqual(missingChatServices(new Set(["app-ai-worker", "app-ai-routing-worker"])), []);
    assert.deepEqual(missingChatServices(new Set(["api"])), ["app-ai-worker", "app-ai-routing-worker"]);
  });

  it("turns tracing off when OpenObserve is not started (minimal profile)", () => {
    assert.equal(tracingEnvValue(["api", "cms", "webapp"]), "false");
    assert.equal(tracingEnvValue(["api", "openobserve", "promtail"]), "true");
  });
});
