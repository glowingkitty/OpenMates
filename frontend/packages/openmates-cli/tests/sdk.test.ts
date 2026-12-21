/**
 * OpenMates npm SDK contract tests.
 *
 * Purpose: verify lazy API-key SDK behavior before product implementation.
 * Architecture: docs/specs/sdk-packages-v1/spec.yml.
 * Security: tests cover API-key unwrap vectors and non-persistent default chats.
 * Run: node --test --experimental-strip-types --loader ./tests/loader.mjs tests/sdk.test.ts
 */
// contract-test-file: tooling

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { encode as toonEncode } from "@toon-format/toon";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { OpenMates } = await import("../src/sdk.ts");
const {
  createApiKeyCryptoMaterial,
  encryptBytesWithAesGcm,
  encryptWithAesGcmCombined,
  bytesToBase64,
  sealChatCompletionRecoveryPayload,
  generateSalt,
} = await import("../src/crypto.ts");
const { buildEncryptedObjectSlugMetadata } = await import("../src/objectSlugs.ts");

const CHAT_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";

async function withServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("OpenMates SDK", () => {
  // contract-test: supporting surface=sdks.npm assertions=app-memories.catalog.no-typed-types,app-memories.surface.semantic-parity
  it("discovers public app Memories without sending private credentials", async () => {
    const memory = {id: 'app:code:svelte', source: 'app', app_id: 'code', revision: 'a'.repeat(64), body: 'Exact published guidance'};
    await withServer((request, response) => {
      assert.equal(request.headers.authorization, undefined);
      assert.match(String(request.url), /^\/v1\/apps\/(?:code\/)?metadata\?include_unavailable=true$/);
      response.writeHead(200, {'content-type': 'application/json'});
      response.end(JSON.stringify(request.url?.includes('/code/') ? {memories: [memory]} : {apps: {code: {memories: [memory]}, other: {}}}));
    }, async apiUrl => {
      const client = new OpenMates({apiKey: 'sk-api-private-never-send', apiUrl, deviceId: 'memory-test'});
      assert.deepEqual(await client.memories.published(), {memories: [memory]});
      assert.deepEqual(await client.memories.published({appId: 'code'}), {memories: [memory]});
    });
  });

  // contract-test: direct surface=sdks.npm assertions=wikipedia-mentions.surfaces.semantic-parity,wikipedia-mentions.references.maximum-three
  it("preserves Wikipedia query, language, and title metadata", async () => {
    const requests: string[] = [];
    await withServer((request, response) => {
      requests.push(String(request.url));
      assert.equal(request.headers.authorization, "Bearer sk-api-test");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ language: "de", title: "Albert Einstein" }));
    }, async (apiUrl) => {
      const wikipedia = new OpenMates({ apiKey: "sk-api-test", apiUrl }).wikipedia;
      assert.deepEqual(await wikipedia.search("AlbertEin", { language: "de", limit: 3 }), {
        language: "de",
        title: "Albert Einstein",
      });
      await wikipedia.summary("Albert_Einstein", { language: "de" });
      await wikipedia.learning("Albert_Einstein", { language: "de" });
    });

    assert.deepEqual(requests, [
      "/v1/wikipedia/search?query=AlbertEin&language=de&limit=3",
      "/v1/wikipedia/summary?title=Albert_Einstein&language=de",
      "/v1/wikipedia/learning?title=Albert_Einstein&language=de",
    ]);
  });

  // contract-test: supporting surface=sdks.npm assertions=wikipedia-mentions.learning.public-cache,wikipedia-mentions.surfaces.semantic-parity
  it("returns the fullscreen article view and keeps the article when suggestions are unavailable", async () => {
    let failSuggestions = false;
    await withServer((request, response) => {
      const isGuide = request.url?.startsWith("/v1/wikipedia/learning?");
      response.writeHead(isGuide && failSuggestions ? 503 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify(isGuide
        ? { questions: ["Why did Ada Lovelace study the Analytical Engine?"], related_articles: [{ title: "Analytical Engine" }] }
        : { title: "Ada Lovelace", extract: "English mathematician" }));
    }, async (apiUrl) => {
      const wikipedia = new OpenMates({ apiKey: "sk-api-test", apiUrl }).wikipedia;
      const article = await wikipedia.article("Ada_Lovelace");
      assert.equal(article.extract, "English mathematician");
      assert.equal(article.suggestions_unavailable, false);
      assert.deepEqual(article.related_articles, [{ title: "Analytical Engine" }]);
      failSuggestions = true;
      const fallback = await wikipedia.article("Ada_Lovelace");
      assert.equal(fallback.extract, "English mathematician");
      assert.equal(fallback.suggestions_unavailable, true);
      assert.deepEqual(fallback.questions, []);
    });
  });

  it("uses an injected opaque device id without deriving it from the platform", async () => {
    await withServer((request, response) => {
      assert.equal(request.headers["x-openmates-sdk"], "npm");
      assert.equal(request.headers["x-openmates-device-identity"], "managed-device-id");
      response.end(JSON.stringify({ success: true }));
    }, async (apiUrl) => {
      await new OpenMates({ apiKey: "sk-api-test", apiUrl, deviceId: "managed-device-id" }).account.info();
    });
  });

  it("allows CLI callers to use the approved CLI API-key device identity", async () => {
    await withServer((request, response) => {
      assert.equal(request.headers["x-openmates-sdk"], "cli");
      assert.equal(request.headers["x-openmates-device-identity"], "cli:linux:x64");
      response.end(JSON.stringify({ success: true }));
    }, async (apiUrl) => {
      await new OpenMates({
        apiKey: "sk-api-test",
        apiUrl,
        sdkName: "cli",
        deviceId: "cli:linux:x64",
      }).account.info();
    });
  });

  it("persists one opaque device id per installation path", async () => {
    const deviceIdPath = join(mkdtempSync(join(tmpdir(), "openmates-sdk-")), "device-id");
    const seen: string[] = [];
    await withServer((request, response) => {
      seen.push(String(request.headers["x-openmates-device-identity"]));
      response.end(JSON.stringify({ success: true }));
    }, async (apiUrl) => {
      await new OpenMates({ apiKey: "first-key", apiUrl, deviceIdPath }).account.info();
      await new OpenMates({ apiKey: "second-key", apiUrl, deviceIdPath }).account.info();
    });
    assert.equal(seen[0], seen[1]);
    assert.equal(seen[0], readFileSync(deviceIdPath, "utf8").trim());
    assert.equal(readFileSync(deviceIdPath, "utf8").includes("first-key"), false);
  });

  it("does not require connect before running a native app skill", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/apps/web/skills/search");
      assert.equal(request.headers.authorization, "Bearer sk-api-test");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ success: true, data: { results: [{ title: "ok" }] } }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      assert.equal("run" in client.apps, false);
      const result = await client.apps.web.search({
        requests: [{ query: "hello" }],
      });
      assert.deepEqual(result, { success: true, data: { results: [{ title: "ok" }] } });
    });
  });

  it("resolves async generated app-skill task responses", async () => {
    const requests: string[] = [];
    await withServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === "/v1/apps/code/skills/image_to_html") {
        response.end(JSON.stringify({
          success: true,
          data: { task_id: "task-image-html", status: "processing" },
          credits_charged: 0,
        }));
        return;
      }
      if (request.url === "/v1/tasks/task-image-html") {
        response.end(JSON.stringify({
          task_id: "task-image-html",
          status: "completed",
          result: {
            html: "<!doctype html><html><body>Generated</body></html>",
            usage: { credits_charged: 30 },
          },
        }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ detail: "not found" }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const result = await client.apps.code.imageToHtml({
        requests: [{ image_base64: "abc", mime_type: "image/png" }],
      });

      assert.deepEqual(result, {
        success: true,
        data: {
          html: "<!doctype html><html><body>Generated</body></html>",
          usage: { credits_charged: 30 },
        },
        credits_charged: 0,
      });
      assert.deepEqual(requests, [
        "POST /v1/apps/code/skills/image_to_html",
        "GET /v1/tasks/task-image-html",
      ]);
    });
  });

  // contract-test: direct surface=sdks.npm assertions=code-run.output.direct-transient,code-run.surface-parity
  it("resolves Code Run status paths and returns final artifact metadata", async () => {
    const requests: string[] = [];
    await withServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === "/v1/apps/code/skills/run") {
        response.end(JSON.stringify({
          success: true,
          data: {
            results: [{
              execution_id: "exec-1",
              status: "queued",
              target_filename: "main.py",
              files: ["main.py"],
              persisted_output: false,
              stream_path: "/v1/code/run/exec-1/stream",
              status_path: "/v1/code/run/exec-1",
            }],
          },
        }));
        return;
      }
      if (request.url === "/v1/code/run/exec-1") {
        response.end(JSON.stringify({
          status: "finished",
          exit_code: 0,
          output: "ok\n",
          artifacts: [{
            normalized_path: "outputs/summary.csv",
            mime_type: "text/csv",
            size_bytes: 12,
            download_url: "https://example.test/download/summary.csv",
          }],
        }));
        return;
      }
      response.statusCode = 404;
      response.end(JSON.stringify({ detail: "not found" }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const result = await client.apps.code.run({
        requests: [{ mode: "direct", entry_path: "main.py", files: [] }],
      }) as Record<string, unknown>;

      const data = result.data as { results: Array<Record<string, unknown>> };
      assert.equal(data.results[0].persisted_output, false);
      assert.deepEqual(data.results[0].final, {
        status: "finished",
        exit_code: 0,
        output: "ok\n",
        artifacts: [{
          normalized_path: "outputs/summary.csv",
          mime_type: "text/csv",
          size_bytes: 12,
          download_url: "https://example.test/download/summary.csv",
        }],
      });
      assert.deepEqual(requests, [
        "POST /v1/apps/code/skills/run",
        "GET /v1/code/run/exec-1",
      ]);
    });
  });

  it("runs Finance connected-account skills through the SDK-only endpoint", async () => {
    let requestBody: Record<string, unknown> | undefined;
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/sdk/connected-account-skills/finance/check_accounts");
      assert.equal(request.headers.authorization, "Bearer sk-api-test");
      request.setEncoding("utf8");
      let raw = "";
      request.on("data", (chunk) => { raw += chunk; });
      request.on("end", () => {
        requestBody = JSON.parse(raw) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ account_count: 1, transaction_count: 2 }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const result = await client.finance.checkAccounts(
        {
          period: "monthly",
          connected_account_requests: [{ source_ref: "revolut:sandbox" }],
          csv_statements: [{ filename: "cash.csv", content: "date,description,amount,currency\n2026-07-01,Cafe,-4.5,EUR" }],
        },
        {
          promptInjectionProtection: false,
          connectedAccountTokenRefInputs: [
            {
              connected_account_id: "acct-1",
              app_id: "finance",
              provider_id: "revolut_business",
              allowed_actions: ["read"],
              action_scope: { provider: "revolut_business" },
              refresh_token_envelope: { refresh_token: "refresh-secret", provider: "revolut_business" },
            },
          ],
        },
      );

      assert.deepEqual(result, { account_count: 1, transaction_count: 2 });
      assert.equal((requestBody?.input as Record<string, unknown>).period, "monthly");
      assert.deepEqual((requestBody?.input as Record<string, unknown>).security, {
        prompt_injection_protection: "disabled",
      });
      const refs = requestBody?.connected_account_token_ref_inputs as Array<Record<string, unknown>>;
      assert.equal(refs[0].provider_id, "revolut_business");
      assert.equal(JSON.stringify(requestBody).includes("access_token"), false);
    });
  });

  it("maps generated app-skill prompt-injection opt-out to request metadata", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/apps/web/skills/search");
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        assert.deepEqual(JSON.parse(body), {
          requests: [{ query: "hello" }],
          security: { prompt_injection_protection: "disabled" },
        });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ success: true }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      await client.apps.web.search(
        { requests: [{ query: "hello" }] },
        { promptInjectionProtection: false },
      );
    });
  });

  it("lists API keys with decrypted labels and Never used metadata", async () => {
    const masterKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("SDK Listed Key", bytesToBase64(masterKey));
    await withServer((request, response) => {
      assert.equal(request.headers.authorization, `Bearer ${material.apiKey.split(".")[0]}`);
      response.setHeader("content-type", "application/json");
      if (request.url === "/v1/sdk/session") {
        response.end(JSON.stringify({
          user: { id: "user-1" },
          key_wrapper: {
            encrypted_key: material.encryptedMasterKey,
            salt: material.saltB64,
            key_iv: material.keyIv,
          },
        }));
        return;
      }
      assert.equal(request.url, "/v1/sdk/settings/api-keys");
      response.end(JSON.stringify({
        api_keys: [{
          id: "key-1",
          encrypted_name: material.encryptedName,
          encrypted_key_prefix: material.encryptedKeyPrefix,
          created_at: "2026-07-15T10:00:00Z",
          last_used_at: null,
          full_access: true,
          scopes: {},
          credit_limit: null,
          pending_device_count: 2,
        }],
      }));
    }, async (apiUrl) => {
      const result = await new OpenMates({ apiKey: material.apiKey, apiUrl }).apiKeys.list();
      assert.equal(result.apiKeys[0].name, "SDK Listed Key");
      assert.equal(result.apiKeys[0].lastUsedLabel, "Never used");
      assert.equal(result.apiKeys[0].pendingDeviceCount, 2);
    });
  });

  it("exposes native image generation skill methods", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/apps/images/skills/generate");
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        assert.deepEqual(JSON.parse(body), {
          requests: [{ prompt: "a friendly robot" }],
        });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ success: true, image: "ok" }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const result = await client.apps.images.generate({
        requests: [{ prompt: "a friendly robot" }],
      });
      assert.deepEqual(result, { success: true, image: "ok" });
    });
  });

  it("does not expose disabled models3d generation skill methods by default", () => {
    const client = new OpenMates({ apiKey: "sk-api-test", apiUrl: "https://api.example.test" });
    assert.equal(typeof client.apps.models3d.search, "function");
    assert.equal((client.apps.models3d as unknown as Record<string, unknown>).generate, undefined);
  });

  it("manages application preview lifecycle through embeds.preview", async () => {
    const requests: Array<{ method?: string; url?: string; body?: Record<string, unknown> }> = [];
    await withServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        requests.push({ method: request.method, url: request.url, body: body ? JSON.parse(body) as Record<string, unknown> : undefined });
        response.setHeader("content-type", "application/json");
        if (request.url === "/v1/applications/embed-1/preview/start") {
          response.end(JSON.stringify({ session_id: "session-1", preview_url: "https://preview.example/t/token/", status: "queued", credits_per_minute: 5 }));
          return;
        }
        if (request.url === "/v1/applications/preview/session-1") {
          response.end(JSON.stringify({ session_id: "session-1", status: "running", events: [], auto_started: false }));
          return;
        }
        if (request.url === "/v1/applications/preview/session-1/open") {
          response.end(JSON.stringify({ session_id: "session-1", status: "running", events: [], auto_started: false }));
          return;
        }
        if (request.url === "/v1/applications/preview/session-1/stop") {
          response.end(JSON.stringify({ session_id: "session-1", status: "stopped", charged_credits: 5 }));
          return;
        }
        response.statusCode = 404;
        response.end(JSON.stringify({ detail: "not found" }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const started = await client.embeds.preview.start("embed-1", { chatId: CHAT_ID, requestedRuntime: "svelte" });
      assert.equal(started.status, "queued");
      const waited = await client.embeds.preview.start("embed-1", { chatId: CHAT_ID, wait: true, timeoutMs: 5_000 });
      assert.equal(waited.status, "running");
      await client.embeds.preview.status("session-1");
      await client.embeds.preview.open("session-1");
      await client.embeds.preview.stop("session-1");
    });

    assert.deepEqual(requests.map((request) => `${request.method} ${request.url}`), [
      "POST /v1/applications/embed-1/preview/start",
      "POST /v1/applications/embed-1/preview/start",
      "GET /v1/applications/preview/session-1",
      "GET /v1/applications/preview/session-1",
      "POST /v1/applications/preview/session-1/open",
      "POST /v1/applications/preview/session-1/stop",
    ]);
    assert.deepEqual(requests[0].body, { chat_id: CHAT_ID, requested_runtime: "svelte" });
    assert.deepEqual(requests[1].body, { chat_id: CHAT_ID });
  });

  it("exposes native models3d search skill methods", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/apps/models3d/skills/search");
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        assert.deepEqual(JSON.parse(body), {
          requests: [{ query: "benchy" }],
        });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ success: true, data: { result_count: 1 } }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const result = await client.apps.models3d.search({
        requests: [{ query: "benchy" }],
      });
      assert.deepEqual(result, { success: true, data: { result_count: 1 } });
    });
  });

  it("exposes native business company financials skill methods", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/apps/business/skills/company_financials");
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        assert.deepEqual(JSON.parse(body), {
          companies: [{ query: "CALM" }],
          period: "latest_annual",
        });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ success: true, data: { result_count: 1 } }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const result = await client.apps.business.companyFinancials({
        companies: [{ query: "CALM" }],
        period: "latest_annual",
      });
      assert.deepEqual(result, { success: true, data: { result_count: 1 } });
    });
  });

  it("exposes native design icon search skill methods", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/apps/design/skills/search_icons");
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        assert.deepEqual(JSON.parse(body), {
          requests: [{ query: "home", count: 12 }],
        });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ success: true, data: { result_count: 1 } }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const result = await client.apps.design.searchIcons({
        requests: [{ query: "home", count: 12 }],
      });
      assert.deepEqual(result, { success: true, data: { result_count: 1 } });
    });
  });

  it("exports design icons through the OpenMates SVG route", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "openmates-icon-export-"));
    const svgOutput = join(tempDir, "home.svg");
    const pngOutput = join(tempDir, "home.png");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M4 12h16v8H4z"/></svg>`;
    const requests: string[] = [];

    await withServer((request, response) => {
      requests.push(String(request.url));
      assert.equal(request.url, "/v1/apps/design/icons/iconify/lucide/home.svg");
      response.setHeader("content-type", "image/svg+xml");
      response.end(svg);
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const svgResult = await client.design.exportIcon({
        prefix: "lucide",
        name: "home",
        color: "#111827",
        outputPath: svgOutput,
      });
      assert.equal(svgResult.format, "svg");
      assert.equal(svgResult.contentType, "image/svg+xml");
      assert.match(readFileSync(svgOutput, "utf-8"), /#111827/);

      const pngResult = await client.design.exportIcon({
        svgPath: "/v1/apps/design/icons/iconify/lucide/home.svg",
        format: "png",
        size: 32,
        outputPath: pngOutput,
      });
      assert.equal(pngResult.format, "png");
      assert.equal(pngResult.contentType, "image/png");
      assert.equal(readFileSync(pngOutput).subarray(1, 4).toString("utf-8"), "PNG");
    });
    assert.deepEqual(requests, [
      "/v1/apps/design/icons/iconify/lucide/home.svg",
      "/v1/apps/design/icons/iconify/lucide/home.svg",
    ]);
  });

  it("defaults new chats to non-persistent mode", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/sdk/chats");
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        assert.equal(JSON.parse(body).save_to_account, false);
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({
          persistent: false,
          response: {
            content: "hi",
            raw: { choices: [{ message: { role: "assistant", content: "hi" } }] },
          },
        }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const response = await client.chats.send("hello");
      assert.equal(response.content, "hi");
    });
  });

  it("rewrites remember-message references before non-persistent SDK sends", async () => {
    let requestBody: Record<string, unknown> | undefined;
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/sdk/chats");
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        requestBody = JSON.parse(body) as Record<string, unknown>;
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ response: { content: "ok" } }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      await client.chats.send("Remember my message @abc12345", {
        history: [{ id: "abc12345-0000-4000-8000-000000000000", role: "user", content: "Earlier\nWith [embed](embed:ref-1)" }],
      });
    });

    assert.equal(
      requestBody?.message,
      "Remember my earlier message:\n\n> Earlier\n> With [embed](embed:ref-1)",
    );
    assert.equal(((requestBody?.history as Record<string, unknown>[])?.[0])?.content, "Earlier\nWith [embed](embed:ref-1)");
  });

  it("preflights saved chats with epoch-1 encrypted recovery material", async () => {
    const masterKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("Saved chat test", bytesToBase64(masterKey));
    const apiKey = material.apiKey;
    const requests: Array<{ url?: string; body: Record<string, unknown>; authorization?: string }> = [];
    const taskId = "77777777-7777-4777-8777-777777777777";
    const jobId = "88888888-8888-4888-8888-888888888888";
    let claimCount = 0;

    await withServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", async () => {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        requests.push({ url: request.url, body: parsed, authorization: request.headers.authorization });
        response.setHeader("content-type", "application/json");
        if (request.url === "/v1/sdk/session") {
          response.end(JSON.stringify({
            user: { id: "11111111-1111-4111-8111-111111111111" },
            key_wrapper: {
              encrypted_key: material.encryptedMasterKey,
              salt: material.saltB64,
              key_iv: material.keyIv,
            },
          }));
          return;
        }
        if (request.url === "/v1/sdk/chats") {
          response.end(JSON.stringify({
            persistent: true,
            chat_id: parsed.chat_id,
            preflight: { state: "ENQUEUED" },
            task_id: taskId,
          }));
          return;
        }
        if (request.url === `/v1/sdk/chats/recovery/${taskId}/claim`) {
          claimCount += 1;
          if (claimCount === 1) {
            response.statusCode = 404;
            response.end(JSON.stringify({ detail: { error: "recovery_job_not_found" } }));
            return;
          }
          const saved = requests.find((entry) => entry.url === "/v1/sdk/chats")!.body;
          const assistantMessageId = taskId;
          const plaintext = JSON.stringify({
            assistant_message_id: assistantMessageId,
            category: "general",
            chat_id: saved.chat_id,
            content: "saved reply",
            job_id: jobId,
            key_version: 1,
            model_name: "test-model",
            turn_id: saved.turn_id,
          });
          const envelope = await sealChatCompletionRecoveryPayload(
            new TextEncoder().encode(plaintext),
            {
              recoveryPublicKey: String(saved.recovery_public_key),
              ownerId: "11111111-1111-4111-8111-111111111111",
              chatId: String(saved.chat_id),
              turnId: String(saved.turn_id),
              jobId,
              assistantMessageId,
              keyVersion: 1,
            },
          );
          response.end(JSON.stringify({
            job_id: jobId,
            state: "LEASED",
            lease_token: "lease-token",
            lease_generation: 1,
            sealed_payload: JSON.stringify(envelope),
            chat_id: saved.chat_id,
            turn_id: saved.turn_id,
            assistant_message_id: assistantMessageId,
            chat_key_version: 1,
          }));
          return;
        }
        assert.equal(request.url, `/v1/sdk/chats/recovery/${taskId}/persist`);
        assert.equal(JSON.stringify(parsed).includes("saved reply"), false);
        assert.equal(parsed.expected_messages_v, 1);
        assert.equal(typeof (parsed.encrypted_assistant_message as Record<string, unknown>).encrypted_content, "string");
        response.end(JSON.stringify({ job_id: jobId, state: "TERMINAL", committed_messages_v: 2 }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey, apiUrl });
      const result = await client.chats.send("save this", {
        saveToAccount: true,
        title: "Saved SDK chat",
        recoveryPollIntervalMs: 1,
      });
      assert.equal(result.content, "saved reply");
    });

    assert.deepEqual(requests.map((request) => request.url), [
      "/v1/sdk/session",
      "/v1/sdk/chats",
      `/v1/sdk/chats/recovery/${taskId}/claim`,
      `/v1/sdk/chats/recovery/${taskId}/claim`,
      `/v1/sdk/chats/recovery/${taskId}/persist`,
    ]);
    assert.ok(requests.every((request) => request.authorization === `Bearer ${apiKey.split(".")[0]}`));
    const saved = requests[1].body;
    assert.equal(saved.save_to_account, true);
    assert.equal(saved.protocol_version, 1);
    assert.match(String(saved.chat_id), /^[0-9a-f-]{36}$/);
    assert.match(String(saved.turn_id), /^[0-9a-f-]{36}$/);
    assert.match(String(saved.message_id), /^[0-9a-f-]{36}$/);
    assert.equal(saved.chat_key_version, 1);
    assert.equal(typeof saved.encrypted_chat_key, "string");
    assert.match(String(saved.recovery_public_key), /^[A-Za-z0-9_-]{43}$/);
    assert.equal("chat_key" in saved, false);
    assert.equal("master_key" in saved, false);
    assert.equal(typeof (saved.encrypted_user_message as Record<string, unknown>).encrypted_content, "string");
    assert.equal(typeof (saved.encrypted_chat_metadata as Record<string, unknown>).encrypted_title, "string");
  });

  it("creates an attached draft plan for goal chats", async () => {
    const masterKey = generateSalt(32);
    const projectKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("Goal chat test", bytesToBase64(masterKey));
    const encryptedProjectKey = await encryptBytesWithAesGcm(projectKey, masterKey);
    const apiKey = material.apiKey;
    const requests: Array<{ url?: string; body: Record<string, unknown> }> = [];
    const taskId = "77777777-7777-4777-8777-777777777777";
    const jobId = "88888888-8888-4888-8888-888888888888";

    await withServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", async () => {
        const parsed = body ? JSON.parse(body) as Record<string, unknown> : {};
        requests.push({ url: request.url, body: parsed });
        response.setHeader("content-type", "application/json");
        if (request.url === "/v1/sdk/session") {
          response.end(JSON.stringify({
            user: { id: "11111111-1111-4111-8111-111111111111" },
            key_wrapper: {
              encrypted_key: material.encryptedMasterKey,
              salt: material.saltB64,
              key_iv: material.keyIv,
            },
          }));
          return;
        }
        if (request.url === "/v1/sdk/chats") {
          response.end(JSON.stringify({ persistent: true, chat_id: parsed.chat_id, task_id: taskId }));
          return;
        }
        if (request.url === `/v1/sdk/chats/recovery/${taskId}/claim`) {
          const saved = requests.find((entry) => entry.url === "/v1/sdk/chats")!.body;
          const assistantMessageId = taskId;
          const plaintext = JSON.stringify({
            assistant_message_id: assistantMessageId,
            category: "general",
            chat_id: saved.chat_id,
            content: "goal reply",
            job_id: jobId,
            key_version: 1,
            model_name: "test-model",
            turn_id: saved.turn_id,
          });
          const envelope = await sealChatCompletionRecoveryPayload(
            new TextEncoder().encode(plaintext),
            {
              recoveryPublicKey: String(saved.recovery_public_key),
              ownerId: "11111111-1111-4111-8111-111111111111",
              chatId: String(saved.chat_id),
              turnId: String(saved.turn_id),
              jobId,
              assistantMessageId,
              keyVersion: 1,
            },
          );
          response.end(JSON.stringify({
            job_id: jobId,
            state: "LEASED",
            lease_token: "lease-token",
            lease_generation: 1,
            sealed_payload: JSON.stringify(envelope),
            chat_id: saved.chat_id,
            turn_id: saved.turn_id,
            assistant_message_id: assistantMessageId,
            chat_key_version: 1,
          }));
          return;
        }
        if (request.url === `/v1/sdk/chats/recovery/${taskId}/persist`) {
          response.end(JSON.stringify({ job_id: jobId, state: "TERMINAL", committed_messages_v: 2 }));
          return;
        }
        if (request.url === `/v1/projects/${PROJECT_ID}`) {
          response.end(JSON.stringify({ project: { project_id: PROJECT_ID, encrypted_project_key: encryptedProjectKey } }));
          return;
        }
        assert.equal(request.url, "/v1/user-plans");
        response.end(JSON.stringify({ plan: parsed }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey, apiUrl });
      const result = await client.chats.send("Start the work", {
        goal: "Ship the docs update",
        goalTitle: "Docs launch",
        projectIds: [PROJECT_ID],
        recoveryPollIntervalMs: 1,
      });
      assert.equal(result.content, "goal reply");
      const plan = result.plan as { title?: string; goal?: string; primaryChatId?: string; status?: string } | undefined;
      assert.equal(plan?.title, "Docs launch");
      assert.equal(plan?.goal, "Ship the docs update");
      assert.equal(plan?.status, "draft");
    });

    assert.deepEqual(requests.map((request) => request.url), [
      "/v1/sdk/session",
      "/v1/sdk/chats",
      `/v1/sdk/chats/recovery/${taskId}/claim`,
      `/v1/sdk/chats/recovery/${taskId}/persist`,
      `/v1/projects/${PROJECT_ID}`,
      "/v1/user-plans",
    ]);
    const saved = requests[1].body;
    const planPayload = requests[5].body;
    assert.equal(saved.save_to_account, true);
    assert.equal(planPayload.primary_chat_id, saved.chat_id);
    assert.equal(planPayload.status, "draft");
    assert.equal(typeof planPayload.encrypted_goal, "string");
    assert.equal(JSON.stringify(planPayload).includes("Ship the docs update"), false);
    const wrappers = planPayload.key_wrappers as Array<Record<string, unknown>>;
    const chatWrapper = wrappers.find((wrapper) => wrapper.key_type === "chat");
    const projectWrapper = wrappers.find((wrapper) => wrapper.key_type === "project");
    assert.equal(chatWrapper?.hashed_chat_id, createHash("sha256").update(String(saved.chat_id)).digest("hex"));
    assert.equal(projectWrapper?.hashed_project_id, createHash("sha256").update(PROJECT_ID).digest("hex"));
  });

  it("rejects goal chats when account persistence is explicitly disabled", async () => {
    const client = new OpenMates({ apiKey: "sk-api-test", apiUrl: "http://127.0.0.1:1" });
    await assert.rejects(
      () => client.chats.send("hello", { goal: "Do the work", saveToAccount: false }),
      /Chat goals require a saved account chat/,
    );
  });

  it("times out clearly while a saved recovery job is unavailable", async () => {
    const masterKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("Saved timeout test", bytesToBase64(masterKey));
    await withServer((request, response) => {
      request.resume();
      request.on("end", () => {
        response.setHeader("content-type", "application/json");
        if (request.url === "/v1/sdk/session") {
          response.end(JSON.stringify({
            user: { id: "11111111-1111-4111-8111-111111111111" },
            key_wrapper: {
              encrypted_key: material.encryptedMasterKey,
              salt: material.saltB64,
              key_iv: material.keyIv,
            },
          }));
          return;
        }
        if (request.url === "/v1/sdk/chats") {
          response.end(JSON.stringify({ task_id: "77777777-7777-4777-8777-777777777777" }));
          return;
        }
        response.statusCode = 404;
        response.end(JSON.stringify({ detail: { error: "recovery_job_not_found" } }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: material.apiKey, apiUrl });
      await assert.rejects(
        () => client.chats.send("save this", {
          saveToAccount: true,
          recoveryPollIntervalMs: 1,
          recoveryTimeoutMs: 5,
        }),
        /Timed out waiting for saved chat recovery/,
      );
    });
  });

  it("rejects nonpositive and unbounded recovery poll intervals", async () => {
    const client = new OpenMates({ apiKey: "sk-api-test", deviceId: "test-device" });
    for (const recoveryPollIntervalMs of [0, -1, Number.POSITIVE_INFINITY]) {
      await assert.rejects(
        () => (client.chats as unknown as { pollRecoveryClaim: (id: string, timeout: number, interval: number) => Promise<unknown> })
          .pollRecoveryClaim("task", 10, recoveryPollIntervalMs),
        /finite and positive/,
      );
    }
  });

  it("fails saved chats before send when SDK key material is unavailable", async () => {
    const urls: string[] = [];
    await withServer((request, response) => {
      urls.push(request.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ key_wrapper: {} }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      await assert.rejects(
        () => client.chats.send("save this", { saveToAccount: true }),
        /API-key-wrapped master key material/,
      );
    });
    assert.deepEqual(urls, ["/v1/sdk/session"]);
  });

  it("sends focus mode metadata with new chat messages", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/sdk/chats");
      let body = "";
      request.on("data", (chunk) => { body += chunk.toString(); });
      request.on("end", () => {
        assert.deepEqual(JSON.parse(body).focus_mode, {
          app_id: "web",
          focus_mode_id: "research",
        });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({
          response: {
            content: "focused",
            raw: { choices: [{ message: { role: "assistant", content: "focused" } }] },
          },
        }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const response = await client.chats.send("research this", {
        focusMode: { appId: "web", focusModeId: "research" },
      });
      assert.equal(response.content, "focused");
    });
  });

  it("lists latest encrypted account chats with a limit", async () => {
    await withServer((request, response) => {
      assert.equal(request.url, "/v1/sdk/chats?limit=3");
      assert.equal(request.method, "GET");
      assert.equal(request.headers.authorization, "Bearer sk-api-test");
      assert.equal(request.headers["x-openmates-sdk"], "npm");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ chats: [{ id: CHAT_ID, encrypted_title: "ciphertext" }] }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      const chats = await client.chats.list({ limit: 3 });
      assert.deepEqual(chats, [{ id: CHAT_ID, encrypted_title: "ciphertext" }]);
    });
  });

  // contract-test: direct surface=sdks.npm assertions=chats.persistence.client-encrypted,chats.surface.semantic-parity,sdk.encryption.local-only,sdk.surface.semantic-parity
  it("lazily unwraps API-key session material and decrypts listed chat metadata", async () => {
    const masterKey = generateSalt(32);
    const chatKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("SDK test key", bytesToBase64(masterKey));
    const encryptedChatKey = await encryptBytesWithAesGcm(chatKey, masterKey);
    const encryptedTitle = await encryptWithAesGcmCombined("Decrypted SDK chat", chatKey);
    const encryptedSummary = await encryptWithAesGcmCombined("Encrypted summary", chatKey);
    const seenUrls: string[] = [];

    await withServer((request, response) => {
      seenUrls.push(`${request.method} ${request.url}`);
      assert.equal(request.headers.authorization, `Bearer ${material.apiKey.split(".")[0]}`);
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === "/v1/sdk/session") {
        response.end(JSON.stringify({
          key_wrapper: {
            encrypted_key: material.encryptedMasterKey,
            salt: material.saltB64,
            key_iv: material.keyIv,
          },
        }));
        return;
      }
      assert.equal(request.url, "/v1/sdk/chats?limit=1");
      response.end(JSON.stringify({
        chats: [{
          id: CHAT_ID,
          encrypted_chat_key: encryptedChatKey,
          encrypted_title: encryptedTitle,
          encrypted_chat_summary: encryptedSummary,
        }],
      }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: material.apiKey, apiUrl });
      const chats = await client.chats.list({ limit: 1 });
      assert.equal(chats[0].title, "Decrypted SDK chat");
      assert.equal(chats[0].chat_summary, "Encrypted summary");
      assert.equal(chats[0].encrypted_title, encryptedTitle);
    });

    assert.deepEqual(seenUrls, ["GET /v1/sdk/chats?limit=1", "POST /v1/sdk/session"]);
  });

  // contract-test: direct surface=sdks.npm assertions=cli.slugs.local-resolution-id-transport,chats.persistence.client-encrypted,chats.surface.semantic-parity,sdk.encryption.local-only,sdk.surface.semantic-parity
  it("searches decrypted chat metadata locally without a server plaintext search endpoint", async () => {
    const masterKey = generateSalt(32);
    const madridChatKey = generateSalt(32);
    const berlinChatKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("SDK search key", bytesToBase64(masterKey));
    const seenUrls: string[] = [];
    const chats = [
      {
        id: "chat-madrid",
        encrypted_chat_key: await encryptBytesWithAesGcm(madridChatKey, masterKey),
        encrypted_title: await encryptWithAesGcmCombined("Madrid itinerary", madridChatKey),
        ...(await buildEncryptedObjectSlugMetadata({ value: "Madrid itinerary", encryptionKey: madridChatKey, lookupKey: masterKey })),
      },
      {
        id: "chat-berlin",
        encrypted_chat_key: await encryptBytesWithAesGcm(berlinChatKey, masterKey),
        encrypted_title: await encryptWithAesGcmCombined("Berlin itinerary", berlinChatKey),
        ...(await buildEncryptedObjectSlugMetadata({ value: "Berlin itinerary", encryptionKey: berlinChatKey, lookupKey: masterKey })),
      },
    ];

    await withServer((request, response) => {
      seenUrls.push(`${request.method} ${request.url}`);
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === "/v1/sdk/session") {
        response.end(JSON.stringify({
          key_wrapper: {
            encrypted_key: material.encryptedMasterKey,
            salt: material.saltB64,
            key_iv: material.keyIv,
          },
        }));
        return;
      }
      assert.equal(request.url, "/v1/sdk/chats?limit=0");
      response.end(JSON.stringify({ chats }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: material.apiKey, apiUrl });
      const results = await client.chats.search("Madrid");
      assert.deepEqual(results.map((chat) => chat.id), ["chat-madrid"]);
      assert.equal(results[0].title, "Madrid itinerary");
      assert.equal(results[0].slug, "madrid-itinerary");
    });

    assert.deepEqual(seenUrls, ["GET /v1/sdk/chats?limit=0", "POST /v1/sdk/session"]);
  });

  // contract-test: direct surface=sdks.npm assertions=cli.slugs.local-resolution-id-transport,chats.persistence.client-encrypted,chats.surface.semantic-parity,sdk.encryption.local-only,sdk.surface.semantic-parity
  it("resolves encrypted saved chat slugs locally before loading a chat", async () => {
    const masterKey = generateSalt(32);
    const chatKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("SDK chat slug key", bytesToBase64(masterKey));
    const encryptedChatKey = await encryptBytesWithAesGcm(chatKey, masterKey);
    const encryptedTitle = await encryptWithAesGcmCombined("Berlin Trip Planning", chatKey);
    const slugMetadata = await buildEncryptedObjectSlugMetadata({ value: "Berlin Trip Planning", encryptionKey: chatKey, lookupKey: masterKey });
    const seenUrls: string[] = [];

    await withServer((request, response) => {
      seenUrls.push(`${request.method} ${request.url}`);
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === "/v1/sdk/session") {
        response.end(JSON.stringify({ key_wrapper: { encrypted_key: material.encryptedMasterKey, salt: material.saltB64, key_iv: material.keyIv } }));
        return;
      }
      if (request.url === "/v1/sdk/chats?limit=0") {
        response.end(JSON.stringify({ chats: [{ id: "chat-berlin", encrypted_chat_key: encryptedChatKey, encrypted_title: encryptedTitle, encrypted_slug: slugMetadata.encrypted_slug }] }));
        return;
      }
      assert.equal(request.url, "/v1/sdk/chats/chat-berlin");
      response.end(JSON.stringify({ chat: { id: "chat-berlin", encrypted_chat_key: encryptedChatKey, encrypted_title: encryptedTitle, encrypted_slug: slugMetadata.encrypted_slug }, messages: [] }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: material.apiKey, apiUrl });
      const loaded = await client.chats.load("berlin-trip-planning") as { chat: { id?: string; slug?: string; title?: string } };
      assert.equal(loaded.chat.id, "chat-berlin");
      assert.equal(loaded.chat.title, "Berlin Trip Planning");
      assert.equal(loaded.chat.slug, "berlin-trip-planning");
    });

    assert.deepEqual(seenUrls, [
      "GET /v1/sdk/chats?limit=0",
      "POST /v1/sdk/session",
      "GET /v1/sdk/chats/chat-berlin",
    ]);
  });

  // contract-test: supporting surface=sdks.npm assertions=hosting-domains.embeds.parent-child,hosting-domains.surface-parity
  it("loads a chat and decrypts encrypted messages client-side", async () => {
    const masterKey = generateSalt(32);
    const chatKey = generateSalt(32);
    const embedKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("SDK load key", bytesToBase64(masterKey));
    const encryptedChatKey = await encryptBytesWithAesGcm(chatKey, masterKey);
    const encryptedTitle = await encryptWithAesGcmCombined("Loaded SDK chat", chatKey);
    const encryptedContent = await encryptWithAesGcmCombined("Hello from encrypted storage", chatKey);
    const encryptedSender = await encryptWithAesGcmCombined("OpenMates", chatKey);
    const encryptedEmbedKey = await encryptBytesWithAesGcm(embedKey, masterKey);
    const encryptedEmbedType = await encryptWithAesGcmCombined("math.calculate", embedKey);
    const encryptedEmbedContent = await encryptWithAesGcmCombined(JSON.stringify({ result: 4 }), embedKey);
    const encryptedEmbedPreview = await encryptWithAesGcmCombined("2 + 2 = 4", embedKey);
    const hashedEmbedId = createHash("sha256").update("embed-1").digest("hex");
    const encryptedToonEmbedType = await encryptWithAesGcmCombined("code", embedKey);
    const encryptedToonEmbedContent = await encryptWithAesGcmCombined(toonEncode({ code: "export default function App() {}", file_path: "src/App.jsx" }), embedKey);
    const encryptedToonEmbedPreview = await encryptWithAesGcmCombined("src/App.jsx", embedKey);
    const hashedToonEmbedId = createHash("sha256").update("embed-2").digest("hex");
    const hostingContent = {
      type: "hosting_domain", domain_ascii: "meet-there.com", availability: "available",
      registration_tiers: [
        { unit: "year", duration_range: { minimum: 1, maximum: 1 }, price_including_tax: 13.09 },
        { unit: "year", min_duration: 2, max_duration: 2, price_including_tax: 26.18 },
      ],
      renewal_tiers: [],
    };
    const hostingChild = {
      embed_id: "domain-child", parent_embed_id: "hosting-parent",
      encrypted_type: await encryptWithAesGcmCombined("hosting_domain", embedKey),
      encrypted_content: await encryptWithAesGcmCombined(toonEncode(hostingContent), embedKey),
    };
    const hostingParent = {
      embed_id: "hosting-parent",
      encrypted_type: await encryptWithAesGcmCombined("app_skill_use", embedKey),
      encrypted_content: await encryptWithAesGcmCombined(toonEncode({ type: "app_skill_use", embed_ids: ["domain-child"] }), embedKey),
    };
    const ownChildKey = generateSalt(32);
    const ownChild = {
      ...hostingChild, embed_id: "own-child",
      encrypted_type: await encryptWithAesGcmCombined("hosting_domain", ownChildKey),
      encrypted_content: await encryptWithAesGcmCombined(JSON.stringify(hostingContent), ownChildKey),
    };
    const blockedChild = { ...hostingChild, embed_id: "blocked-child" };
    const hashId = (id: string) => createHash("sha256").update(id).digest("hex");
    const ownChildWrapper = await encryptBytesWithAesGcm(ownChildKey, masterKey);
    const invalidChildWrapper = await encryptBytesWithAesGcm(embedKey, generateSalt(32));
    const seenUrls: string[] = [];

    await withServer((request, response) => {
      seenUrls.push(`${request.method} ${request.url}`);
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === "/v1/sdk/session") {
        response.end(JSON.stringify({
          key_wrapper: {
            encrypted_key: material.encryptedMasterKey,
            salt: material.saltB64,
            key_iv: material.keyIv,
          },
        }));
        return;
      }
      assert.equal(request.url, `/v1/sdk/chats/${CHAT_ID}`);
      response.end(JSON.stringify({
        chat: { id: CHAT_ID, encrypted_chat_key: encryptedChatKey, encrypted_title: encryptedTitle },
        messages: [{ id: "message-1", encrypted_content: encryptedContent, encrypted_sender_name: encryptedSender }],
        embeds: [
          { embed_id: "embed-1", encrypted_type: encryptedEmbedType, encrypted_content: encryptedEmbedContent, encrypted_text_preview: encryptedEmbedPreview },
          { embed_id: "embed-2", encrypted_type: encryptedToonEmbedType, encrypted_content: encryptedToonEmbedContent, encrypted_text_preview: encryptedToonEmbedPreview },
          hostingChild, hostingParent, ownChild, blockedChild,
        ],
        embed_keys: [
          { hashed_embed_id: hashedEmbedId, key_type: "master", encrypted_embed_key: encryptedEmbedKey },
          { hashed_embed_id: hashedToonEmbedId, key_type: "master", encrypted_embed_key: encryptedEmbedKey },
          { hashed_embed_id: hashId("hosting-parent"), key_type: "master", encrypted_embed_key: encryptedEmbedKey },
          { hashed_embed_id: hashId("own-child"), key_type: "master", encrypted_embed_key: ownChildWrapper },
          { hashed_embed_id: hashId("blocked-child"), key_type: "master", encrypted_embed_key: invalidChildWrapper },
        ],
      }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: material.apiKey, apiUrl });
      const loaded = await client.chats.load(CHAT_ID) as { chat: { title?: string }; messages: Array<Record<string, unknown>>; embeds: Array<Record<string, unknown>> };
      assert.equal(loaded.chat.title, "Loaded SDK chat");
      assert.equal(loaded.messages[0].content, "Hello from encrypted storage");
      assert.equal(loaded.messages[0].senderName, "OpenMates");
      assert.equal(loaded.messages[0].encrypted_content, encryptedContent);
      assert.equal(loaded.embeds[0].type, "math.calculate");
      assert.deepEqual(loaded.embeds[0].content, { result: 4 });
      assert.equal(loaded.embeds[0].textPreview, "2 + 2 = 4");
      assert.equal(loaded.embeds[1].type, "code");
      assert.deepEqual(loaded.embeds[1].content, { code: "export default function App() {}", file_path: "src/App.jsx" });
      assert.equal(loaded.embeds[1].textPreview, "src/App.jsx");
      assert.equal(loaded.embeds[2].type, "hosting_domain");
      assert.deepEqual(loaded.embeds[2].content, hostingContent);
      assert.deepEqual(loaded.embeds[3].content, { type: "app_skill_use", embed_ids: ["domain-child"] });
      assert.deepEqual(loaded.embeds[4].content, hostingContent);
      assert.deepEqual(loaded.embeds[5], blockedChild, "failed own wrapper must not fall back to the parent key");
    });

    assert.deepEqual(seenUrls, [`GET /v1/sdk/chats/${CHAT_ID}`, "POST /v1/sdk/session"]);
  });

  it("supports chat messages, encrypted fork payloads, and rewind dry runs", async () => {
    const masterKey = generateSalt(32);
    const chatKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("SDK fork key", bytesToBase64(masterKey));
    const encryptedChatKey = await encryptBytesWithAesGcm(chatKey, masterKey);
    const encryptedTitle = await encryptWithAesGcmCombined("Source chat", chatKey);
    const encryptedQuestion = await encryptWithAesGcmCombined("First question", chatKey);
    const encryptedAnswer = await encryptWithAesGcmCombined("First answer", chatKey);
    const requests: Array<{ method?: string; url?: string; body?: Record<string, unknown> }> = [];

    await withServer((request, response) => {
      let raw = "";
      request.on("data", (chunk) => { raw += chunk.toString(); });
      request.on("end", () => {
        const body = raw ? JSON.parse(raw) as Record<string, unknown> : undefined;
        requests.push({ method: request.method, url: request.url, body });
        response.writeHead(200, { "content-type": "application/json" });
        if (request.url === "/v1/sdk/session") {
          response.end(JSON.stringify({ key_wrapper: { encrypted_key: material.encryptedMasterKey, salt: material.saltB64, key_iv: material.keyIv } }));
          return;
        }
        if (request.url === `/v1/sdk/chats/${CHAT_ID}` && request.method === "GET") {
          response.end(JSON.stringify({
            chat: { id: CHAT_ID, encrypted_chat_key: encryptedChatKey, encrypted_title: encryptedTitle, messages_v: 2 },
            messages: [
              { client_message_id: "user-1", chat_id: CHAT_ID, role: "user", encrypted_content: encryptedQuestion, created_at: 10 },
              { client_message_id: "assistant-1", chat_id: CHAT_ID, role: "assistant", encrypted_content: encryptedAnswer, user_message_id: "user-1", created_at: 20 },
            ],
          }));
          return;
        }
        if (request.url === `/v1/sdk/chats/${CHAT_ID}/messages?direction=latest&limit=30` && request.method === "GET") {
          response.end(JSON.stringify({
            chat: { id: CHAT_ID, encrypted_chat_key: encryptedChatKey, encrypted_title: encryptedTitle, messages_v: 2 },
            messages: [
              { client_message_id: "user-1", chat_id: CHAT_ID, role: "user", encrypted_content: encryptedQuestion, created_at: 10 },
              { client_message_id: "assistant-1", chat_id: CHAT_ID, role: "assistant", encrypted_content: encryptedAnswer, user_message_id: "user-1", created_at: 20 },
            ],
            has_more_before: true,
            has_more_after: false,
            start_cursor: { created_at: 10, message_id: "user-1" },
            end_cursor: { created_at: 20, message_id: "assistant-1" },
            anchor_found: true,
            server_message_count: 200,
          }));
          return;
        }
        if (request.url === `/v1/sdk/chats/${CHAT_ID}/fork`) {
          assert.equal(JSON.stringify(body).includes("First question"), false);
          assert.equal(JSON.stringify(body).includes("First answer"), false);
          assert.equal((body?.encrypted_messages as unknown[]).length, 2);
          response.end(JSON.stringify({ success: true, chat_id: body?.new_chat_id, copied_message_count: 2, messages_v: 2 }));
          return;
        }
        if (request.url === `/v1/sdk/chats/${CHAT_ID}/rewind`) {
          assert.deepEqual(body, {
            protocol_version: 1,
            to_message_id: "user-1",
            expected_messages_v: 2,
            dry_run: true,
            confirm_destructive: false,
          });
          response.end(JSON.stringify({ success: true, dry_run: true, chat_id: CHAT_ID, planned_deleted_message_count: 1, messages_v: 2 }));
          return;
        }
        response.writeHead(404);
        response.end(JSON.stringify({ detail: "not found" }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: material.apiKey, apiUrl });
      const listed = await client.chats.messages({ chatId: CHAT_ID });
      assert.equal(listed.messages[0].content, "First question");
      assert.equal(listed.messages[1].preview, "First answer");
      assert.equal(listed.hasMoreBefore, true);
      assert.equal(listed.serverMessageCount, 200);
      const forked = await client.chats.fork({ chatId: CHAT_ID, fromMessageId: "assistant-1", title: "Forked" });
      assert.equal(forked.copied_message_count, 2);
      const rewind = await client.chats.rewind({ chatId: CHAT_ID, toMessageId: "user-1", dryRun: true });
      assert.equal(rewind.dry_run, true);
    });

    assert.deepEqual(requests.map((request) => `${request.method} ${request.url}`), [
      `GET /v1/sdk/chats/${CHAT_ID}/messages?direction=latest&limit=30`,
      "POST /v1/sdk/session",
      `GET /v1/sdk/chats/${CHAT_ID}`,
      `POST /v1/sdk/chats/${CHAT_ID}/fork`,
      `GET /v1/sdk/chats/${CHAT_ID}`,
      `POST /v1/sdk/chats/${CHAT_ID}/rewind`,
    ]);
  });

  it("defaults chat listing to 10 and allows limit 0 for all chats", async () => {
    const urls: string[] = [];
    await withServer((request, response) => {
      urls.push(request.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ chats: [] }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      await client.chats.list();
      await client.chats.list({ limit: 0 });
      assert.deepEqual(urls, ["/v1/sdk/chats?limit=10", "/v1/sdk/chats?limit=0"]);
    });
  });

  it("keeps chats.messages all true on the full-history load route", async () => {
    const masterKey = generateSalt(32);
    const chatKey = generateSalt(32);
    const material = await createApiKeyCryptoMaterial("SDK all messages key", bytesToBase64(masterKey));
    const encryptedChatKey = await encryptBytesWithAesGcm(chatKey, masterKey);
    const encryptedContent = await encryptWithAesGcmCombined("Full history message", chatKey);
    const urls: string[] = [];

    await withServer((request, response) => {
      urls.push(`${request.method} ${request.url}`);
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === "/v1/sdk/session") {
        response.end(JSON.stringify({ key_wrapper: { encrypted_key: material.encryptedMasterKey, salt: material.saltB64, key_iv: material.keyIv } }));
        return;
      }
      assert.equal(request.url, `/v1/sdk/chats/${CHAT_ID}`);
      response.end(JSON.stringify({
        chat: { id: CHAT_ID, encrypted_chat_key: encryptedChatKey },
        messages: [{ client_message_id: "message-1", chat_id: CHAT_ID, role: "assistant", encrypted_content: encryptedContent, created_at: 1 }],
      }));
    }, async (apiUrl) => {
      const result = await new OpenMates({ apiKey: material.apiKey, apiUrl }).chats.messages({ chatId: CHAT_ID, all: true });

      assert.equal(result.messages[0].content, "Full history message");
      assert.equal(result.hasMoreBefore, false);
    });

    assert.deepEqual(urls, [`GET /v1/sdk/chats/${CHAT_ID}`, "POST /v1/sdk/session"]);
  });

  it("sends collaborative-build learning mode request bodies", async () => {
    const bodies: Array<{ url?: string; body: unknown }> = [];
    await withServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        bodies.push({ url: request.url, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ enabled: true }));
      });
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });
      await client.learningMode.enable({ ageGroup: "16_18", passcode: "teach-1234" });
      await client.learningMode.enable({ ageGroup: "16_18", passcode: "teach-1234", collaborativeBuild: false });
      await client.learningMode.collaborative({ enabled: true, passcode: "teach-1234" });
      await client.learningMode.collaborative({ enabled: false });
    });

    assert.deepEqual(bodies, [
      { url: "/v1/sdk/learning-mode/enable", body: { age_group: "16_18", passcode: "teach-1234" } },
      { url: "/v1/sdk/learning-mode/enable", body: { age_group: "16_18", passcode: "teach-1234", collaborative_build: false } },
      { url: "/v1/sdk/learning-mode/collaborative", body: { enabled: true, passcode: "teach-1234" } },
      { url: "/v1/sdk/learning-mode/collaborative", body: { enabled: false } },
    ]);
  });

  it("exposes named CLI parity namespaces without generic passthroughs", async () => {
    const requests: Array<{ method?: string; url?: string }> = [];
    await withServer((request, response) => {
      requests.push({ method: request.method, url: request.url });
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, suggestions: ["next"] }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });

      assert.equal("run" in client.apps, false);
      assert.equal("newsletter" in client, false);
      assert.equal("setEmail" in client.notifications, false);
      assert.equal("setBackupReminder" in client.notifications, false);
      assert.equal("stream" in client.notifications, false);
      await client.account.info();
      await client.account.setTimezone("Europe/Berlin");
      await client.chats.search("Madrid", { limit: 5 });
      await client.chats.load(CHAT_ID);
      await client.settings.setDarkMode(true);
      await client.settings.setModelDefaults({
        default_ai_model_simple: "google/gemini-3.5-flash-lite",
        default_ai_model_complex: "google/gemini-3.7-flash",
        default_ai_model_most_demanding: "google/gemini-3.7-flash-high",
      });
      await client.billing.listInvoices();
      await client.docs.search("sdk");
      await client.embeds.versions("embed-1");
      await client.notifications.list({ limit: 2 });
      await client.reminders.list();
      await client.learningMode.status();
      await client.learningMode.enable({ ageGroup: "16_18", passcode: "teach-1234" });
      await client.learningMode.disable("teach-1234");
      await client.learningMode.collaborative({ enabled: true, passcode: "teach-1234" });
      await client.inspirations.list({ language: "de" });
      await client.newChatSuggestions.list({ limit: 4 });
    });

    assert.deepEqual(requests, [
      { method: "GET", url: "/v1/sdk/account" },
      { method: "POST", url: "/v1/sdk/account/timezone" },
      { method: "GET", url: "/v1/sdk/chats?limit=0" },
      { method: "GET", url: `/v1/sdk/chats/${CHAT_ID}` },
      { method: "POST", url: "/v1/sdk/settings/dark-mode" },
      { method: "POST", url: "/v1/sdk/settings/ai-model-defaults" },
      { method: "GET", url: "/v1/sdk/billing/invoices" },
      { method: "GET", url: "/v1/sdk/docs/search?q=sdk" },
      { method: "GET", url: "/v1/sdk/embeds/embed-1/versions" },
      { method: "GET", url: "/v1/sdk/notifications?limit=2" },
      { method: "GET", url: "/v1/sdk/reminders" },
      { method: "GET", url: "/v1/sdk/learning-mode" },
      { method: "POST", url: "/v1/sdk/learning-mode/enable" },
      { method: "POST", url: "/v1/sdk/learning-mode/disable" },
      { method: "POST", url: "/v1/sdk/learning-mode/collaborative" },
      { method: "GET", url: "/v1/sdk/inspirations?lang=de" },
      { method: "GET", url: "/v1/sdk/new-chat-suggestions?limit=4" },
    ]);
  });

  it("routes previously blocked SDK parity surfaces to concrete SDK endpoints", async () => {
    const requests: Array<{ method?: string; url?: string }> = [];
    await withServer((request, response) => {
      requests.push({ method: request.method, url: request.url });
      response.writeHead(200, { "content-type": "application/json" });
      if (request.url === `/v1/sdk/chats/${CHAT_ID}`) {
        response.end(JSON.stringify({ chat: { id: CHAT_ID }, messages: [] }));
        return;
      }
      response.end(JSON.stringify({ ok: true, memories: [], suggestions: [], embed_keys: [] }));
    }, async (apiUrl) => {
      const client = new OpenMates({ apiKey: "sk-api-test", apiUrl });

      await client.chats.followUps(CHAT_ID);
      await client.chats.export(CHAT_ID);
      await client.account.listInterests();
      await client.billing.usageOverview({ query: { granularity: "monthly", months: 2 } });
      await client.billing.usageDetails({ type: "chat", identifier: CHAT_ID, yearMonth: "2026-08" });
      await client.billing.chatTotal(CHAT_ID);
      await client.billing.usageExport();
      await client.billing.createBankTransferOrder(110000);
      await client.embeds.show("embed-1");
      await assert.rejects(() => client.connectedAccounts.import({ payload: "invalid", passcode: "123456" }), /must start with OMCA1/);
      await client.feedback.assistantResponse({ rating: 5 });
      await client.benchmark.estimate({ suite: "quick" });
      await assert.rejects(() => client.settings.shareDebugLogs({ confirmed: true }), /not available through the API-key SDK yet/);
    });

    assert.deepEqual(requests, [
      { method: "GET", url: `/v1/sdk/chats/${CHAT_ID}` },
      { method: "GET", url: `/v1/sdk/chats/${CHAT_ID}` },
      { method: "POST", url: `/v1/sdk/chats/${CHAT_ID}/export` },
      { method: "GET", url: "/v1/sdk/account/topic-preferences" },
      { method: "GET", url: "/v1/sdk/billing/usage/overview?granularity=monthly&months=2" },
      { method: "GET", url: `/v1/sdk/billing/usage/details?type=chat&identifier=${CHAT_ID}&year_month=2026-08` },
      { method: "GET", url: `/v1/sdk/billing/usage/chat-total?chat_id=${CHAT_ID}` },
      { method: "GET", url: "/v1/sdk/billing/usage/export" },
      { method: "POST", url: "/v1/sdk/billing/bank-transfer-orders" },
      { method: "GET", url: "/v1/sdk/embeds/embed-1" },
      { method: "POST", url: "/v1/sdk/feedback/assistant-response" },
      { method: "POST", url: "/v1/sdk/benchmark/estimate" },
    ]);
  });

  it("requires explicit confirmation for destructive SDK operations", async () => {
    const client = new OpenMates({ apiKey: "sk-api-test", apiUrl: "http://127.0.0.1" });

    await assert.rejects(
      () => client.chats.delete(CHAT_ID, {}),
      /requires confirmed: true/,
    );
    await assert.rejects(
      () => client.chats.rewind({ chatId: CHAT_ID, toMessageId: "message-1" }),
      /requires confirmed: true/,
    );
    await assert.rejects(
      () => client.chats.retry({ chatId: CHAT_ID }),
      /requires confirmed: true/,
    );
    await assert.rejects(
      () => client.memories.delete("memory-1", {}),
      /requires confirmed: true/,
    );
    await assert.rejects(
      () => client.embeds.restoreVersion("embed-1", 1, {}),
      /requires confirmed: true/,
    );
  });
});
