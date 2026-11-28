// contract-test-file: tooling
// Guards stable release resolution for `openmates server install` when many
// installs share one network address: a GitHub API rate limit (403/429) falls
// back to the public release feed, a token is sent when set, and a failed
// fallback names the two ways out.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveStableImageTag } from "../src/releaseChannel.ts";

type Call = { url: string; init?: RequestInit };

function fakeFetch(handler: (url: string, init?: RequestInit) => Response, calls: Call[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
}

describe("stable release resolution", () => {
  it("uses the API answer when it is available and sends GITHUB_TOKEN", async () => {
    const calls: Call[] = [];
    const tag = await resolveStableImageTag(
      fakeFetch(() => new Response(JSON.stringify([{ draft: false, tag_name: "v0.31.0" }, { draft: false, tag_name: "v0.32.1" }]), { status: 200 }), calls),
      { GITHUB_TOKEN: "ghp_abc" },
      () => {},
    );
    assert.equal(tag, "v0.32.1");
    assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, "Bearer ghp_abc");
  });

  it("falls back to the public release feed on a rate limit and says so", async () => {
    const calls: Call[] = [];
    const warnings: string[] = [];
    const tag = await resolveStableImageTag(
      fakeFetch((url) => url.includes("api.github.com")
        ? new Response("rate limited", { status: 403 })
        : new Response('<link href="https://github.com/glowingkitty/OpenMates/releases/tag/v0.31.0"/><link href="https://github.com/glowingkitty/OpenMates/releases/tag/v0.9.0-alpha"/><link href="https://github.com/glowingkitty/OpenMates/releases/tag/v0.20.0"/>', { status: 200 }), calls),
      {},
      (message) => warnings.push(message),
    );
    assert.equal(tag, "v0.31.0");
    assert.equal(calls.length, 2);
    assert.match(calls[1].url, /releases\.atom$/);
    assert.match(warnings[0], /HTTP 403/);
  });

  it("explains how to proceed when the fallback also fails", async () => {
    await assert.rejects(
      resolveStableImageTag(
        fakeFetch((url) => url.includes("api.github.com")
          ? new Response("", { status: 429 })
          : new Response("<feed></feed>", { status: 200 }), []),
        {},
        () => {},
      ),
      /GITHUB_TOKEN.*--image-tag vX\.Y\.Z/,
    );
  });
});
