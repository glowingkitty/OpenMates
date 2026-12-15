// contract-test-file: tooling
// Guards the installation preparation helpers of `openmates server install`:
// OpenRouter key validation, .env upsert, image list parsing, the ready check and
// the source-mode bind mount directories Docker would otherwise create as root.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  rootCleanupDockerArgs,
  needsStagedFirstStart,
  runStagedFirstStart,
  describeOpenRouterKeyCheck,
  parseComposeImages,
  parseOpenRouterKeyResponse,
  prepareSourceBindDirectories,
  renderReadyCheck,
  validateOpenRouterKey,
} from "../src/serverPrepare.ts";
import { upsertEnvValue } from "../src/serverPlanning.ts";

const jsonResponse = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("OpenRouter key validation", () => {
  it("parses 200 with and without limit_remaining", () => {
    assert.deepEqual(parseOpenRouterKeyResponse(200, { data: { limit_remaining: 4.5 } }), { state: "valid", limitRemaining: 4.5 });
    assert.deepEqual(parseOpenRouterKeyResponse(200, { data: { usage: 1 } }), { state: "valid", limitRemaining: null });
  });

  it("treats 401 as invalid", async () => {
    assert.deepEqual(parseOpenRouterKeyResponse(401, null), { state: "invalid" });
    assert.deepEqual(await validateOpenRouterKey("k", jsonResponse(401, {})), { state: "invalid" });
  });

  it("sends the bearer key and reports remaining credit without echoing the key", async () => {
    let auth = "";
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      auth = (init.headers as Record<string, string>).Authorization;
      return new Response(JSON.stringify({ data: { limit_remaining: 5 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const check = await validateOpenRouterKey("sk-or-secret", fakeFetch);
    assert.equal(auth, "Bearer sk-or-secret");
    const text = describeOpenRouterKeyCheck(check);
    assert.match(text, /Key valid/);
    assert.match(text, /5\.00/);
    assert.ok(!text.includes("sk-or-secret"));
  });

  it("maps network errors to unreachable", async () => {
    const failing = (async () => { throw new Error("getaddrinfo ENOTFOUND"); }) as unknown as typeof fetch;
    const check = await validateOpenRouterKey("k", failing);
    assert.equal(check.state, "unreachable");
    assert.match(describeOpenRouterKeyCheck(check), /Saving it anyway/);
  });
});

describe(".env upsert for the OpenRouter key", () => {
  it("adds a missing line and replaces an existing one, preserving others", () => {
    const added = upsertEnvValue("A=1\nB=2\n", "SECRET__OPENROUTER__API_KEY", "x");
    assert.equal(added, "A=1\nB=2\n\nSECRET__OPENROUTER__API_KEY=x\n");
    const replaced = upsertEnvValue("A=1\nSECRET__OPENROUTER__API_KEY=\nB=2\n", "SECRET__OPENROUTER__API_KEY", "y");
    assert.equal(replaced, "A=1\nSECRET__OPENROUTER__API_KEY=y\nB=2\n");
  });
});

describe("compose image list", () => {
  it("dedupes, sorts and ignores noise", () => {
    const out = "ghcr.io/x/openmates-api:v1\n\nghcr.io/x/openmates-web:v1\nghcr.io/x/openmates-api:v1\n  postgres:16 \n";
    assert.deepEqual(parseComposeImages(out), ["ghcr.io/x/openmates-api:v1", "ghcr.io/x/openmates-web:v1", "postgres:16"]);
  });
});

describe("ready check rendering", () => {
  it("is ready with all images and shows the invite code", () => {
    const r = renderReadyCheck({ dockerRunning: true, imagesPresent: 12, imagesRequired: 12, openRouterKeySet: true, inviteCode: "ABC" });
    assert.equal(r.ready, true);
    const text = r.lines.join("\n");
    assert.match(text, /12\/12/);
    assert.match(text, /Invite code: ABC/);
    assert.match(text, /openmates server start/);
  });

  it("is not ready with missing images and mentions the skipped key command", () => {
    const r = renderReadyCheck({ dockerRunning: true, imagesPresent: 3, imagesRequired: 12, openRouterKeySet: false });
    assert.equal(r.ready, false);
    const text = r.lines.join("\n");
    assert.match(text, /✗ Images present: 3\/12/);
    assert.match(text, /openmates server ai key openrouter/);
  });

  it("is not ready when the installed release has no chat-answering worker", () => {
    const r = renderReadyCheck({
      dockerRunning: true,
      imagesPresent: 10,
      imagesRequired: 10,
      openRouterKeySet: true,
      missingChatWorkers: ["app-ai-routing-worker"],
    });
    assert.equal(r.ready, false);
    const text = r.lines.join("\n");
    assert.match(text, /✗ Chat worker missing: app-ai-routing-worker/);
    assert.match(text, /openmates server update/);
    assert.doesNotMatch(text, /Installation complete/);
  });
});

describe("source bind mount directories", () => {
  it("creates missing directories with explicit modes and leaves existing ones alone", () => {
    const existing = new Set(["/srv/om/backend/core/api/logs"]);
    const made: Array<[string, number]> = [];
    const chmods: Array<[string, number]> = [];
    const created = prepareSourceBindDirectories("/srv/om/", {
      exists: (path) => existing.has(path),
      mkdir: (path, mode) => { made.push([path, mode]); },
      chmod: (path, mode) => { chmods.push([path, mode]); },
    });
    assert.ok(!created.includes("/srv/om/backend/core/api/logs"), "an existing logs dir is never widened");
    assert.deepEqual(made, chmods);
    const modes = Object.fromEntries(made);
    assert.equal(modes["/srv/om/backend/core/vault/setup/data"], 0o700);
    assert.equal(modes["/srv/om/.openmates/app-packages"], 0o755);
    assert.ok(created.indexOf("/srv/om/.openmates") < created.indexOf("/srv/om/.openmates/app-packages"));
  });

  it("makes a newly created logs directory writable for the api user", () => {
    const made: Record<string, number> = {};
    prepareSourceBindDirectories("/srv/om", {
      exists: () => false, mkdir: (path, mode) => { made[path] = mode; }, chmod: () => {},
    });
    assert.equal(made["/srv/om/backend/core/api/logs"], 0o777);
  });
});

describe("staged first start", () => {
  it("is needed only for a core start whose setup never succeeded", () => {
    assert.equal(needsStagedFirstStart({ role: "core", selectedServices: null, cmsSetupState: null }), true);
    assert.equal(needsStagedFirstStart({ role: "core", selectedServices: null, cmsSetupState: "exited 1" }), true);
    assert.equal(needsStagedFirstStart({ role: "core", selectedServices: null, cmsSetupState: "exited 0" }), false);
    assert.equal(needsStagedFirstStart({ role: "core", selectedServices: ["api", "cms", "cms-setup"], cmsSetupState: null }), true);
    assert.equal(needsStagedFirstStart({ role: "core", selectedServices: ["app-ai-worker"], cmsSetupState: null }), false);
    assert.equal(needsStagedFirstStart({ role: "worker", selectedServices: null, cmsSetupState: null }), false);
  });

  it("starts cms, then setup, waits for it, and stops on a failed setup", async () => {
    const calls: string[][] = [];
    const logs: string[] = [];
    await runStagedFirstStart({ compose: ["compose"], run: async (args) => { calls.push(args); return 0; }, waitForSetup: async () => 0, waitForCmsHealthy: async () => true, log: (m) => logs.push(m) });
    assert.deepEqual(calls, [["compose", "up", "-d", "cms"], ["compose", "up", "-d", "--no-deps", "cms-setup"]]);
    assert.match(logs[0], /10 to 20 minutes/);
    await assert.rejects(
      runStagedFirstStart({ compose: ["compose"], run: async () => 0, waitForSetup: async () => 3, waitForCmsHealthy: async () => true, log: () => {} }),
      /exit code 3.*openmates server start/,
    );
    await assert.rejects(
      runStagedFirstStart({ compose: ["compose"], run: async () => 0, waitForSetup: async () => 0, waitForCmsHealthy: async () => false, log: () => {} }),
      /did not become healthy/,
    );
  });
});

describe("root cleanup on uninstall", () => {
  it("mounts only the install folder and deletes its contents without network", () => {
    const args = rootCleanupDockerArgs("/home/user/openmates/", "postgres:13-alpine");
    assert.deepEqual(args.slice(0, 6), ["run", "--rm", "--network", "none", "--entrypoint", "find"]);
    assert.ok(args.includes("/home/user/openmates:/openmates-uninstall"));
    assert.deepEqual(args.slice(-6), ["postgres:13-alpine", "/openmates-uninstall", "-mindepth", "1", "-xdev", "-delete"]);
  });

  it("refuses the root folder, top-level folders and relative paths", () => {
    for (const path of ["/", "/home", "openmates", "/home/"]) {
      assert.throws(() => rootCleanupDockerArgs(path, "alpine"), /Refusing/);
    }
  });
});
