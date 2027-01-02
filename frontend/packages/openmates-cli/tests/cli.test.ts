// contract-test-file: tooling
/**
 * Unit tests for CLI argument parsing, blocked paths, URL derivation,
 * suggestion parsing, and new chat suggestion rendering.
 *
 * These run without network access — all network calls are expected to throw.
 *
 * Run: cd frontend/packages/openmates-cli && npm run build && node --test tests/cli.test.ts
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync, symlinkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";
import { parse as parseYaml } from "yaml";
import { encryptBytesWithAesGcm } from "../src/crypto.ts";
import { createAccountChatIdentity } from "../src/directChats.ts";

// Import from compiled dist — the .js extension imports in src/ require the build step
import {
  deriveAppUrl,
  serializeToYaml,
  getExtForLang,
  defaultCloneBranchForVersion,
  buildAssistantFeedbackDecision,
  INTEREST_TAG_IDS,
  normalizeInterestTagIds,
} from "../dist/index.js";
import {
  buildTravelConnectionsRequest,
  waitForWorkflowRun,
  requireExactConfirmation,
  resolveProjectContext,
  shouldRequireTrustedAccountGuard,
  assertTrustedAccountCommandAllowed,
  assertTrustedAccountGuardEnvironment,
  buildProjectDefaultFocus,
  extractExplicitProjectMentions,
  readRootProjectInstructions,
  renderProjectWriteApprovalRequest,
  renderRemoteCommandEvent,
} from "../dist/cli.js";

const execFileAsync = promisify(execFile);
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const CLI_PACKAGE_VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")).version as string;
const GOAL_CHAT_PROJECT_ID = "55555555-5555-4555-8555-555555555555";

function runCli(args: string[], env: Record<string, string> = {}): string {
  return execFileSync("node", ["dist/cli.js", ...args], {
    cwd: PACKAGE_ROOT,
    encoding: "utf-8",
    env: { ...process.env, TERM: "dumb", ...env },
    timeout: 15_000,
  });
}

function runCliWithoutSession(args: string[]): string {
  const tempHome = join(tmpdir(), `openmates-cli-no-session-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(tempHome, { recursive: true });
  try {
    return runCli(args, { HOME: tempHome, USERPROFILE: tempHome });
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
  }
}

function runCliWithoutSessionResult(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const tempHome = join(tmpdir(), `openmates-cli-no-session-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(tempHome, { recursive: true });
  try {
    const result = spawnSync("node", ["dist/cli.js", ...args], {
      cwd: PACKAGE_ROOT,
      encoding: "utf-8",
      env: { ...process.env, TERM: "dumb", HOME: tempHome, USERPROFILE: tempHome },
      timeout: 15_000,
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
  }
}

// specification: cli.credentials.storage-mode
// assertion: unavailable-keyring-keeps-recovery-and-maintenance-reachable
async function withUnavailableKeyring<T>(
  apiUrl: string,
  run: (fixture: { env: Record<string, string | undefined>; sessionPath: string; original: string; callsPath: string }) => Promise<T> | T,
): Promise<T> {
  const home = mkdtempSync(join(tmpdir(), "openmates-keyring-recovery-"));
  const stateDir = join(home, ".openmates");
  const bin = join(home, "bin");
  mkdirSync(stateDir, { mode: 0o700 });
  mkdirSync(bin);
  const callsPath = join(home, "keyring-calls");
  for (const executable of ["security", "secret-tool"]) {
    const path = join(bin, executable);
    writeFileSync(path, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$KEYRING_CALLS"\nexit 1\n', { mode: 0o700 });
  }
  const sessionPath = join(stateDir, "session.json");
  const original = JSON.stringify({
    apiUrl, sessionId: "saved-keyring-session", wsToken: "old-ws-token",
    cookies: { auth_refresh_token: "must-not-send-stale-cookie" },
    masterKeyStorage: "keychain", emailEncryptionKeyStorage: "keychain",
    hashedEmail: "synthetic-hash", userEmailSalt: "synthetic-salt", createdAt: Date.now(),
    authorizerDeviceName: null, autoLogoutMinutes: null,
  });
  writeFileSync(sessionPath, original, { mode: 0o600 });
  try {
    return await run({ sessionPath, original, callsPath, env: {
      HOME: home, USERPROFILE: home, OPENMATES_STATE_DIR: stateDir, OPENMATES_PROFILE: "",
      OPENMATES_API_URL: undefined, OPENMATES_ACCOUNT_GUARD: "",
      PATH: `${bin}:${process.env.PATH}`, KEYRING_CALLS: callsPath,
      OPENMATES_CLI_LATEST_VERSION: CLI_PACKAGE_VERSION,
    } });
  } finally { rmSync(home, { recursive: true, force: true }); }
}

describe("unavailable-keyring recovery", () => {
  it("preserves help, version, and update without reading keys; protected commands fail safely", async () => {
    await withUnavailableKeyring("https://api.dev.openmates.org", ({ env, sessionPath, original, callsPath }) => {
      for (const args of [
        ["help"], ["--help"], ["tasks", "--help"], ["tasks", "list", "--help"],
        ["version"], ["--version"], ["update", "--dry-run", "--json"],
        ["upgrade", "--dry-run", "--json"],
      ]) {
        const result = spawnSync(process.execPath, ["dist/cli.js", ...args], {
          cwd: PACKAGE_ROOT, encoding: "utf-8", env: { ...process.env, ...env }, timeout: 15_000,
        });
        assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
        assert.equal(readFileSync(sessionPath, "utf-8"), original);
        assert.equal(existsSync(callsPath), false, "maintenance must not access the keyring");
      }
      const protectedResult = spawnSync(process.execPath, ["dist/cli.js", "whoami", "--json"], {
        cwd: PACKAGE_ROOT, encoding: "utf-8", env: { ...process.env, ...env }, timeout: 15_000,
      });
      assert.notEqual(protectedResult.status, 0);
      assert.match(protectedResult.stderr, /Unlock your OS keyring.*openmates login/);
      assert.equal(existsSync(callsPath), true, "protected commands must still load keys");
      assert.equal(readFileSync(sessionPath, "utf-8"), original);
    });
  });

  for (const outcome of ["failed", "cancelled"] as const) {
    it(`starts fresh login on the saved API and preserves the session when pairing is ${outcome}`, async () => {
      const requests: { path: string; cookie: string | undefined }[] = [];
      const server = createServer((request, response) => {
        requests.push({ path: request.url ?? "", cookie: request.headers.cookie });
        response.setHeader("Content-Type", "application/json");
        if (request.url === "/v1/auth/pair/v2/initiate") {
          if (outcome === "failed") {
            response.statusCode = 503;
            response.end(JSON.stringify({ message: "synthetic initiate failure" }));
          } else {
            response.end(JSON.stringify({ protocol_version: 2, token: "ABC123", expires_at: Math.floor(Date.now() / 1000) + 60 }));
          }
        } else if (request.method === "DELETE") {
          response.end(JSON.stringify({ success: true }));
        } else {
          response.end(JSON.stringify({ status: "cancelled" }));
        }
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const address = server.address();
        assert.ok(address && typeof address !== "string");
        await withUnavailableKeyring(`http://127.0.0.1:${address.port}`, async ({ env, sessionPath, original, callsPath }) => {
          await assert.rejects(execFileAsync(process.execPath, ["dist/cli.js", "login"], {
            cwd: PACKAGE_ROOT, env: { ...process.env, ...env }, timeout: 15_000,
          }), outcome === "failed" ? /synthetic initiate failure/ : /Pairing cancelled/);
          assert.equal(requests[0]?.path, "/v1/auth/pair/v2/initiate");
          assert.ok(requests.every((request) => !request.cookie), "fresh pairing must not send saved cookies");
          assert.equal(existsSync(callsPath), false);
          assert.equal(readFileSync(sessionPath, "utf-8"), original);
        });
      } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
    });
  }
});

describe("account-guard command policy", () => {
  it("guards authenticated commands while preserving recovery and maintenance commands", () => {
    assert.strictEqual(shouldRequireTrustedAccountGuard("tasks"), true);
    assert.strictEqual(shouldRequireTrustedAccountGuard(undefined), true);
    for (const command of ["login", "logout", "whoami", "help", "version", "server", "docs", "support", "update", "upgrade"]) {
      assert.strictEqual(shouldRequireTrustedAccountGuard(command), false, command);
    }
    for (const command of ["signup", "e2e"]) {
      assert.throws(() => assertTrustedAccountCommandAllowed(command), /disabled/i);
    }
  });

  it("pins the trusted profile and dev API", () => {
    const environment = {
      OPENMATES_PROFILE: "codex-personal",
      OPENMATES_API_URL: "https://api.dev.openmates.org",
    };
    assert.doesNotThrow(() => assertTrustedAccountGuardEnvironment({}, environment));
    assert.throws(
      () => assertTrustedAccountGuardEnvironment({}, { ...environment, OPENMATES_PROFILE: "test" }),
      /OPENMATES_PROFILE/,
    );
    assert.throws(
      () => assertTrustedAccountGuardEnvironment({ "api-url": "https://api.openmates.org" }, environment),
      /override/i,
    );
    assert.throws(
      () => assertTrustedAccountGuardEnvironment({}, { ...environment, OPENMATES_STATE_DIR: "/tmp/test-account" }),
      /OPENMATES_STATE_DIR/,
    );
  });
});

async function withUpdateRequiredMock<T>(
  run: (params: { apiUrl: string; tempHome: string; frameTypes: string[]; requestPaths: string[] }) => Promise<T>,
): Promise<T> {
  const tempHome = join(tmpdir(), `openmates-cli-update-required-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const stateDir = join(tempHome, ".openmates");
  const frameTypes: string[] = [];
  const requestPaths: string[] = [];
  mkdirSync(stateDir, { recursive: true });
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer((request, response) => {
    if (request.url) requestPaths.push(`${request.method ?? "GET"} ${request.url}`);
    if (request.method === "POST" && request.url === "/v1/auth/session") {
      writeJson(response, {
        success: true,
        ws_token: "fresh-ws-token",
        user: { id: "11111111-1111-4111-8111-111111111111" },
      });
      return;
    }
    if (request.method === "GET" && request.url === "/v1/sdk/memories") {
      writeJson(response, { memories: [] });
      return;
    }
    if (request.method === "GET" && request.url === "/v1/learning-mode") {
      writeJson(response, { enabled: false, age_group: null, failed_attempts: 0, deactivation_blocked_until: null });
      return;
    }
    response.writeHead(404);
    response.end();
  });
  server.on("upgrade", (request, socket, head) => {
    if (request.url) requestPaths.push(`${request.method ?? "GET"} ${request.url}`);
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: "server_capabilities", payload: { capabilities: [] } }));
      ws.send(JSON.stringify({ type: "recovery_outputs_discovery_complete", payload: { status: "completed" } }));
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as { type: string };
        frameTypes.push(frame.type);
        if (frame.type === "chat_turn_preflight") {
          ws.send(JSON.stringify({
            type: "error",
            payload: {
              code: "client_update_required",
              message: "Please update OpenMates before sending another saved chat message.",
            },
          }));
        }
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  try {
    return await run({ apiUrl, tempHome, frameTypes, requestPaths });
  } finally {
    wss.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withChatDeleteMock<T>(
  run: (params: { apiUrl: string; tempHome: string; frameTypes: string[]; requestPaths: string[] }) => Promise<T>,
): Promise<T> {
  const tempHome = join(tmpdir(), `openmates-cli-chat-delete-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const stateDir = join(tempHome, ".openmates");
  const frameTypes: string[] = [];
  const requestPaths: string[] = [];
  mkdirSync(stateDir, { recursive: true });
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer((request, response) => {
    if (request.url) requestPaths.push(`${request.method ?? "GET"} ${request.url}`);
    if (request.method === "POST" && request.url === "/v1/auth/session") {
      writeJson(response, {
        success: true,
        ws_token: "fresh-ws-token",
        user: { id: "11111111-1111-4111-8111-111111111111" },
      });
      return;
    }
    response.writeHead(404);
    response.end();
  });
  server.on("upgrade", (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as { type: string; payload?: Record<string, unknown> };
        frameTypes.push(frame.type);
        if (frame.type === "native_client_lifecycle") {
          assert.equal(frame.payload?.client_type, "cli");
          assert.equal(frame.payload?.interactive, false);
          ws.send(JSON.stringify({ type: "native_client_lifecycle_ack", payload: frame.payload }));
          if (frame.payload?.is_foreground === true) {
            ws.send(JSON.stringify({ type: "recovery_outputs_discovery_complete", payload: { status: "completed" } }));
          }
          return;
        }
        if (frame.type === "delete_chat") {
          ws.send(JSON.stringify({
            type: "chat_deleted",
            payload: { chat_id: frame.payload?.chat_id ?? frame.payload?.chatId },
          }));
        }
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    masterKeyStorage: "plaintext",
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  try {
    return await run({ apiUrl, tempHome, frameTypes, requestPaths });
  } finally {
    wss.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withWorkspaceAskFallbackChatMock<T>(
  run: (params: { apiUrl: string; tempHome: string; frameTypes: string[]; requestPaths: string[]; chatMessages: string[]; clientCapabilities: string[][] }) => Promise<T>,
): Promise<T> {
  const tempHome = join(tmpdir(), `openmates-cli-ask-fallback-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const stateDir = join(tempHome, ".openmates");
  const frameTypes: string[] = [];
  const requestPaths: string[] = [];
  const chatMessages: string[] = [];
  const clientCapabilities: string[][] = [];
  mkdirSync(stateDir, { recursive: true });
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer(async (request, response) => {
    if (request.url) requestPaths.push(`${request.method ?? "GET"} ${request.url}`);
    if (request.method === "POST" && request.url === "/v1/workflows/ask") {
      await readJsonBody(request);
      writeJson(response, {
        outcome: "fallback_to_chat",
        applied: false,
        fallback_to_chat: true,
        fallback_message: "clarification required before applying workspace ask",
        change_set_id: null,
        summary: "clarification required before applying workspace ask",
        changed_entries: [],
        undo_all_command: null,
        undo_entry_commands: [],
        warnings: [],
      });
      return;
    }
    if (request.method === "POST" && request.url === "/v1/auth/session") {
      writeJson(response, {
        success: true,
        ws_token: "fresh-ws-token",
        user: { id: "11111111-1111-4111-8111-111111111111" },
      });
      return;
    }
    if (request.method === "GET" && request.url === "/v1/settings/export-account-data?include_usage=false&include_invoices=false") {
      writeJson(response, { data: { app_settings_memories: [] } });
      return;
    }
    response.writeHead(404);
    response.end();
  });
  server.on("upgrade", (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: "server_capabilities", payload: { capabilities: [] } }));
      ws.send(JSON.stringify({ type: "recovery_outputs_discovery_complete", payload: { status: "completed" } }));
      let turnId = "turn-1";
      let chatId = "chat-1";
      let messageId = "message-1";
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as { type: string; payload?: Record<string, unknown> };
        frameTypes.push(frame.type);
        const payload = frame.payload ?? {};
        if (frame.type === "chat_turn_preflight") {
          turnId = String(payload.turn_id ?? turnId);
          chatId = String(payload.chat_id ?? chatId);
          messageId = String(payload.message_id ?? messageId);
          ws.send(JSON.stringify({
            type: "chat_turn_preflight_ack",
            payload: { turn_id: turnId, preflight_id: "preflight-1", committed_messages_v: 1 },
          }));
          return;
        }
        if (frame.type === "chat_message_added") {
          const message = payload.message as Record<string, unknown> | undefined;
          if (typeof message?.content === "string") chatMessages.push(message.content);
          clientCapabilities.push(Array.isArray(payload.client_capabilities) ? payload.client_capabilities.filter((item): item is string => typeof item === "string") : []);
          ws.send(JSON.stringify({
            type: "chat_message_confirmed",
            payload: { chat_id: chatId, message_id: messageId, new_messages_v: 1 },
          }));
          setTimeout(() => {
            ws.send(JSON.stringify({
              type: "ai_message_update",
              payload: {
                chat_id: chatId,
                user_message_id: messageId,
                message_id: "assistant-1",
                full_content_so_far: "I can help narrow this down. Which workflow should I update?",
                is_final_chunk: true,
                category: "general",
                model_name: "Test Model",
                recovery_job_id: "recovery-1",
                recovery_protocol_version: 1,
              },
            }));
            ws.send(JSON.stringify({
              type: "post_processing_metadata",
              payload: { chat_id: chatId, follow_up_request_suggestions: [] },
            }));
          }, 10);
          return;
        }
        if (frame.type === "recovery_job_claim") {
          ws.send(JSON.stringify({
            type: "recovery_job_claimed",
            payload: {
              job_id: "recovery-1",
              state: "TERMINAL",
              chat_id: chatId,
              turn_id: turnId,
              assistant_message_id: "assistant-1",
              chat_key_version: 1,
            },
          }));
        }
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    masterKeyStorage: "plaintext",
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  try {
    return await run({ apiUrl, tempHome, frameTypes, requestPaths, chatMessages, clientCapabilities });
  } finally {
    wss.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withGoalChatMock<T>(
  run: (params: { apiUrl: string; tempHome: string; frameTypes: string[]; requestPaths: string[]; chatMessages: string[]; planRequests: Record<string, unknown>[] }) => Promise<T>,
): Promise<T> {
  const tempHome = join(tmpdir(), `openmates-cli-goal-chat-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const stateDir = join(tempHome, ".openmates");
  const frameTypes: string[] = [];
  const requestPaths: string[] = [];
  const chatMessages: string[] = [];
  const planRequests: Record<string, unknown>[] = [];
  const encryptedProjectKey = await encryptBytesWithAesGcm(Buffer.alloc(32, 9), Buffer.alloc(32));
  let latestChatId = "11111111-2222-4333-8444-555555555555";
  let latestEncryptedChatKey = "";
  mkdirSync(stateDir, { recursive: true });
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer(async (request, response) => {
    if (request.url) requestPaths.push(`${request.method ?? "GET"} ${request.url}`);
    if (request.method === "POST" && request.url === "/v1/auth/session") {
      writeJson(response, {
        success: true,
        ws_token: "fresh-ws-token",
        user: { id: "11111111-1111-4111-8111-111111111111" },
      });
      return;
    }
    if (request.method === "GET" && request.url === "/v1/settings/export-account-data?include_usage=false&include_invoices=false") {
      writeJson(response, { data: { app_settings_memories: [] } });
      return;
    }
    if (request.method === "POST" && request.url === "/v1/user-plans") {
      const body = await readJsonBody(request);
      planRequests.push(body);
      writeJson(response, { plan: body });
      return;
    }
    if (request.method === "GET" && request.url === "/v1/projects?include_archived=true") {
      writeJson(response, { projects: [{ project_id: GOAL_CHAT_PROJECT_ID, encrypted_project_key: encryptedProjectKey }] });
      return;
    }
    response.writeHead(404);
    response.end();
  });
  server.on("upgrade", (request, socket, head) => {
    if (request.url) requestPaths.push(`${request.method ?? "GET"} ${request.url}`);
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: "server_capabilities", payload: { capabilities: [] } }));
      ws.send(JSON.stringify({ type: "recovery_outputs_discovery_complete", payload: { status: "completed" } }));
      let turnId = "22222222-2222-4222-8222-222222222222";
      let chatId = "11111111-2222-4333-8444-555555555555";
      let messageId = "33333333-3333-4333-8333-333333333333";
      ws.on("message", (raw) => {
        const frame = JSON.parse(raw.toString()) as { type: string; payload?: Record<string, unknown> };
        frameTypes.push(frame.type);
        const payload = frame.payload ?? {};
        if (frame.type === "chat_turn_preflight") {
          turnId = String(payload.turn_id ?? turnId);
          chatId = String(payload.chat_id ?? chatId);
          latestChatId = chatId;
          latestEncryptedChatKey = String(payload.encrypted_chat_key ?? latestEncryptedChatKey);
          messageId = String(payload.message_id ?? messageId);
          ws.send(JSON.stringify({
            type: "chat_turn_preflight_ack",
            payload: { chat_id: chatId, turn_id: turnId, preflight_id: "preflight-1", committed_messages_v: 1 },
          }));
          return;
        }
        if (frame.type === "chat_message_added") {
          const message = payload.message as Record<string, unknown> | undefined;
          if (typeof message?.content === "string") chatMessages.push(message.content);
          ws.send(JSON.stringify({
            type: "chat_message_confirmed",
            payload: { chat_id: chatId, message_id: messageId, new_messages_v: 1 },
          }));
          setTimeout(() => {
            ws.send(JSON.stringify({
              type: "ai_message_update",
              payload: {
                chat_id: chatId,
                user_message_id: messageId,
                message_id: "44444444-4444-4444-8444-444444444444",
                full_content_so_far: "I will start with a concise plan.",
                is_final_chunk: true,
                category: "general",
                model_name: "Test Model",
                recovery_job_id: "recovery-1",
                recovery_protocol_version: 1,
              },
            }));
            ws.send(JSON.stringify({
              type: "post_processing_metadata",
              payload: { chat_id: chatId, follow_up_request_suggestions: [] },
            }));
          }, 10);
          return;
        }
        if (frame.type === "recovery_job_claim") {
          ws.send(JSON.stringify({
            type: "recovery_job_claimed",
            payload: {
              job_id: "recovery-1",
              state: "TERMINAL",
              chat_id: chatId,
              turn_id: turnId,
              assistant_message_id: "44444444-4444-4444-8444-444444444444",
              chat_key_version: 1,
            },
          }));
        }
        if (frame.type === "phased_sync_request") {
          ws.send(JSON.stringify({
            type: "phase_2_last_20_chats_ready",
            payload: {
              total_chat_count: 1,
              chats: [{
                chat_details: {
                  id: latestChatId,
                  encrypted_chat_key: latestEncryptedChatKey,
                  messages_v: 1,
                  title_v: 0,
                  draft_v: 0,
                  last_edited_overall_timestamp: 1780000000,
                },
              }],
            },
          }));
          ws.send(JSON.stringify({ type: "phased_sync_complete", payload: {} }));
        }
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    masterKeyStorage: "plaintext",
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  try {
    return await run({ apiUrl, tempHome, frameTypes, requestPaths, chatMessages, planRequests });
  } finally {
    wss.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function runCliWithEmptyCacheSession(
  apiUrl: string,
  args: string[],
): Promise<{ stderr: string; stdout: string }> {
  const tempHome = join(tmpdir(), `openmates-cli-empty-cache-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const stateDir = join(tempHome, ".openmates");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);
  writeFileSync(join(stateDir, "sync_cache.json"), `${JSON.stringify({
    syncedAt: Date.now(),
    totalChatCount: 0,
    loadedChatCount: 0,
    chats: [],
    embeds: [],
    embedKeys: [],
  })}\n`);

  try {
    await execFileAsync("node", ["dist/cli.js", ...args], {
      cwd: PACKAGE_ROOT,
      encoding: "utf-8",
      env: { ...process.env, TERM: "dumb", HOME: tempHome, USERPROFILE: tempHome, OPENMATES_API_URL: apiUrl },
      timeout: 15_000,
    });
    assert.fail("restore should require local encrypted embed state");
  } catch (error) {
    return {
      stderr: (error as { stderr?: string }).stderr ?? String(error),
      stdout: (error as { stdout?: string }).stdout ?? "",
    };
  } finally {
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withBillingInvoicesMockApi<T>(
  run: (params: {
    apiUrl: string;
    requests: Array<{ method: string; url: string }>;
    tempHome: string;
  }) => T | Promise<T>,
): Promise<T> {
  const requests: Array<{ method: string; url: string }> = [];
  const tempHome = join(
    tmpdir(),
    `openmates-cli-billing-invoices-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  const stateDir = join(tempHome, ".openmates");
  mkdirSync(stateDir, { recursive: true });

  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/v1/payments/invoices") {
        assert.match(String(request.headers.cookie ?? ""), /auth_refresh_token=refresh-token/);
        requests.push({ method: request.method, url: request.url });
        writeJson(response, {
          invoices: [
            {
              id: "bt_pending_invoice_test",
              order_id: "bt_pending_invoice_test",
              date: "2026-07-03",
              amount: "10000",
              credits_purchased: 110000,
              filename: "",
              is_gift_card: false,
              refunded_at: null,
              refund_status: null,
              currency: "eur",
              provider: "bank_transfer",
              bank_transfer_reference: "OM-CLI-PENDING",
              transaction_status: "pending",
              document_status: "pending_bank_transfer",
            },
            {
              id: "invoice_completed_bank_transfer_test",
              order_id: "bt_completed_invoice_test",
              date: "2026-07-02",
              amount: "2000",
              credits_purchased: 21000,
              filename: "Invoice_2026_07_02.pdf",
              is_gift_card: false,
              refunded_at: null,
              refund_status: "none",
              currency: "eur",
              provider: "bank_transfer",
              bank_transfer_reference: "OM-CLI-COMPLETED",
              transaction_status: "completed",
              document_status: "ready",
            },
          ],
        });
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  try {
    return await run({ apiUrl, requests, tempHome });
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withUsageMockApi<T>(
  run: (params: {
    apiUrl: string;
    requests: Array<{ method: string; url: string }>;
    tempHome: string;
  }) => T | Promise<T>,
): Promise<T> {
  const requests: Array<{ method: string; url: string }> = [];
  const tempHome = join(
    tmpdir(),
    `openmates-cli-usage-overview-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  const stateDir = join(tempHome, ".openmates");
  mkdirSync(stateDir, { recursive: true });

  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url?.startsWith("/v1/settings/usage/overview")) {
        assert.match(String(request.headers.cookie ?? ""), /auth_refresh_token=refresh-token/);
        requests.push({ method: request.method, url: request.url });
        writeJson(response, {
          granularity: "weekly",
          totals: { credits: 42, entries: 2, input_tokens: 100, output_tokens: 50, total_tokens: 150 },
          periods: [
            { period_key: "2026-W30", totals: { credits: 42, entries: 2, input_tokens: 100, output_tokens: 50, total_tokens: 150 } },
          ],
          freshness: { is_stale: false, staleness_seconds: 5 },
        });
        return;
      }
      if (request.method === "GET" && request.url?.startsWith("/v1/settings/usage/details")) {
        requests.push({ method: request.method, url: request.url });
        writeJson(response, { entries: [{ charge_id: "charge-1" }], count: 1 });
        return;
      }
      if (request.method === "GET" && request.url?.startsWith("/v1/settings/usage/chat-total")) {
        requests.push({ method: request.method, url: request.url });
        writeJson(response, { chat_id: "chat-1", total_credits: 42 });
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  try {
    return await run({ apiUrl, requests, tempHome });
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withTeamsContextMockApi<T>(
  run: (params: {
    apiUrl: string;
    requests: Array<{ method: string; url: string }>;
    tempHome: string;
  }) => T | Promise<T>,
): Promise<T> {
  const requests: Array<{ method: string; url: string }> = [];
  const tempHome = join(
    tmpdir(),
    `openmates-cli-teams-context-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  const stateDir = join(tempHome, ".openmates");
  mkdirSync(stateDir, { recursive: true });
  const { record: accountKeyRecord } = await createAccountChatIdentity(Buffer.alloc(32));

  const server = createServer(async (request, response) => {
    try {
      if (request.url) requests.push({ method: request.method ?? "GET", url: request.url });
      if (request.method === "POST" && request.url === "/v1/auth/session") {
        writeJson(response, { success: true, ws_token: "fresh-ws-token",
          user: { id: "11111111-1111-4111-8111-111111111111" } });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/account/chat-encryption-key") {
        writeJson(response, { key: accountKeyRecord });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/teams") {
        writeJson(response, {
          teams: [
            { team_id: "team-design", slug: "design", role: "admin", status: "active" },
            { team_id: "team-engineering", slug: "engineering", role: "member", status: "active" },
          ],
        });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/teams/team-design/billing") {
        writeJson(response, { billing: { balance_credits: 1200, payment_tier: "team" } });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/settings/billing") {
        writeJson(response, { credits: 75, payment_tier: "free" });
        return;
      }
      writeJsonStatus(response, 404, { detail: "not found" });
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
    activeTeamId: null,
  })}\n`);

  try {
    return await run({ apiUrl, requests, tempHome });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

function readRepoText(path: string): string {
  return readFileSync(join(REPO_ROOT, path), "utf-8");
}

describe("connected account import command", () => {
  it("is listed in global help and prints contextual help", () => {
    assert.match(runCli(["help"]), /openmates connected-accounts \[--help\]/);
    const output = runCli(["connected-accounts", "--help"]);
    assert.match(output, /openmates connected-accounts import --payload <OMCA1\.\.\.>/);
    assert.match(output, /hidden prompt/);
    assert.match(output, /Team connected accounts are not supported/);
  });

  it("rejects team connected-account imports in Teams V1", () => {
    const result = runCliWithoutSessionResult([
      "connected-accounts",
      "import",
      "--team",
      "team-1",
      "--payload",
      "OMCA1.placeholder",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Team connected accounts are not supported yet/);
  });

  it("rejects passcodes passed as flags", () => {
    const result = runCliWithoutSessionResult([
      "connected-accounts",
      "import",
      "--payload",
      "OMCA1.placeholder",
      "--passcode",
      "secret",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /passcodes must be entered through the hidden prompt/);
  });

  it("requires a logged-in CLI session before prompting for import passcode", () => {
    const result = runCliWithoutSessionResult([
      "connected-accounts",
      "import",
      "--payload",
      "OMCA1.placeholder",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Not logged in/);
  });

  it("does not print imported account labels because labels may contain provider emails", () => {
    const source = readRepoText("frontend/packages/openmates-cli/src/cli.ts");
    assert.doesNotMatch(source, /label: result\.label/);
    assert.doesNotMatch(source, /Connected account imported: \$\{result\.label\}/);
  });
});

describe("Revolut Business connect-account command", () => {
  it("generates a local private key and public X509 certificate without login", () => {
    const tempHome = join(tmpdir(), `openmates-cli-revolut-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tempHome, { recursive: true });
    try {
      const output = runCli(["connect-account", "revolut-business", "--json"], {
        HOME: tempHome,
        USERPROFILE: tempHome,
        REVOLUT_BUSINESS_SERVER_EGRESS_IPS: "8.8.8.8",
      });
      const result = JSON.parse(output) as Record<string, unknown>;
      assert.equal(result.provider_id, "revolut_business");
      assert.equal(result.environment, "sandbox");
      assert.equal(result.certificate_title, "OpenMates FinanceApp");
      assert.equal(result.oauth_redirect_uri, "https://app.dev.openmates.org/oauth/revolut-business/callback");
      assert.deepEqual(result.server_egress_ip_addresses, ["8.8.8.8"]);
      assert.equal(result.server_egress_ip_source, "configured");
      assert.match(String(result.public_certificate_pem), /^-----BEGIN CERTIFICATE-----/);
      assert.match(String(result.public_certificate_pem), /-----END CERTIFICATE-----$/);
      assert.match(String(result.docs_url), /developer\.revolut\.com/);
      assert.ok(existsSync(String(result.private_key_path)));
      assert.ok(existsSync(String(result.public_certificate_path)));
      assert.match(readFileSync(String(result.public_certificate_path), "utf-8"), /BEGIN CERTIFICATE/);
      assert.match(readFileSync(String(result.private_key_path), "utf-8"), /BEGIN (RSA )?PRIVATE KEY/);
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it("prints Revolut setup guidance and refuses accidental overwrite", () => {
    const tempHome = join(tmpdir(), `openmates-cli-revolut-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tempHome, { recursive: true });
    try {
      const first = runCli(["connect-account", "revolut"], {
        HOME: tempHome,
        USERPROFILE: tempHome,
        REVOLUT_BUSINESS_SERVER_EGRESS_IPS: "8.8.8.8",
      });
      assert.match(first, /Certificate title: OpenMates FinanceApp/);
      assert.match(first, /OAuth redirect URI: https:\/\/app\.dev\.openmates\.org\/oauth\/revolut-business\/callback/);
      assert.match(first, /Production IP whitelist: 8\.8\.8\.8/);
      assert.match(first, /X509 public key:/);
      assert.match(first, /Manual setup docs: https:\/\/developer\.revolut\.com/);
      const second = spawnSync("node", ["dist/cli.js", "connect-account", "revolut"], {
        cwd: PACKAGE_ROOT,
        encoding: "utf-8",
        env: { ...process.env, TERM: "dumb", HOME: tempHome, USERPROFILE: tempHome },
        timeout: 15_000,
      });
      assert.notEqual(second.status, 0);
      assert.match(second.stderr, /already exist/);
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it("prints sandbox consent URL and validates exchange-code dry run", () => {
    const consentOutput = runCliWithoutSession([
      "connect-account",
      "revolut-business",
      "consent-url",
      "--client-id",
      "client-123",
      "--json",
    ]);
    const consent = JSON.parse(consentOutput) as Record<string, string>;
    assert.equal(consent.environment, "sandbox");
    assert.match(consent.consent_url, /^https:\/\/sandbox-business\.revolut\.com\/app-confirm\?/);
    assert.match(consent.consent_url, /client_id=client-123/);
    assert.match(consent.consent_url, /scope=READ/);

    const dryRunOutput = runCliWithoutSession([
      "connect-account",
      "revolut-business",
      "exchange-code",
      "--client-id",
      "client-123",
      "--code",
      "https://app.dev.openmates.org/oauth/revolut-business/callback?code=oa_sand_test",
      "--dry-run",
      "--json",
    ]);
    const dryRun = JSON.parse(dryRunOutput) as Record<string, string | boolean>;
    assert.equal(dryRun.provider_id, "revolut_business");
    assert.equal(dryRun.code_present, true);
    assert.equal(dryRun.token_url, "https://sandbox-b2b.revolut.com/api/1.0/auth/token");
  });
});

describe("embeds preview command", () => {
  it("prints application preview lifecycle help", () => {
    const output = runCli(["embeds", "--help"]);
    assert.match(output, /openmates embeds show <embed-id> \[--chat <chat-id>\]/);
    assert.match(output, /openmates embeds add-to-project <embed-id> <project-id>/);
    assert.match(output, /openmates embeds remove-from-project <embed-id> <project-id>/);
    assert.match(output, /openmates embeds preview start <embed-id> --chat-id <chat-id>/);
    assert.match(output, /openmates embeds preview status <session-id>/);
    assert.match(output, /openmates embeds preview open <session-id>/);
    assert.match(output, /openmates embeds preview stop <session-id>/);
  });
});

describe("benchmark command", () => {
  it("is listed in global help", () => {
    const output = runCli(["help"]);
    assert.match(output, /openmates benchmark \[--help\]/);
  });

  it("prints model benchmark help", () => {
    const output = runCli(["benchmark", "--help"]);
    assert.match(output, /openmates benchmark model <provider\/model> \[provider\/model\.\.\.\]/);
    assert.match(output, /google\/gemini-3-flash-preview/);
    assert.match(output, /--compare/);
    assert.match(output, /--case/);
    assert.match(output, /--extensive-size/);
    assert.match(output, /--parallel/);
    assert.match(output, /--image/);
  });

  it("supports priced dry-run without login and uses Gemini 3 Flash as default judge", () => {
    const output = runCliWithoutSession([
      "benchmark",
      "model",
      "google/gemini-3.5-flash",
      "--dry-run",
      "--suite",
      "quick",
      "--json",
    ]);
    const data = JSON.parse(output) as Record<string, unknown>;
    assert.equal(data.status, "planned");
    assert.equal(data.targetModel, "google/gemini-3.5-flash");
    assert.deepEqual(data.targetModels, ["google/gemini-3.5-flash"]);
    assert.equal(data.judgeModel, "google/gemini-3-flash-preview");
    assert.equal(data.spendsCredits, false);
    const summary = data.summary as Record<string, unknown>;
    assert.equal(summary.total, 5);
    const estimate = data.estimatedCredits as Record<string, unknown>;
    assert.equal(typeof estimate.totalCredits, "number");
    assert.ok((estimate.totalCredits as number) > 0);
  });

  it("supports comparison dry-run with multiple models", () => {
    const output = runCliWithoutSession([
      "benchmark",
      "model",
      "google/gemini-3.5-flash",
      "google/gemini-3-flash-preview",
      "--compare",
      "--dry-run",
      "--json",
    ]);
    const data = JSON.parse(output) as Record<string, unknown>;
    assert.equal(data.compare, true);
    assert.deepEqual(data.targetModels, ["google/gemini-3.5-flash", "google/gemini-3-flash-preview"]);
    const summary = data.summary as Record<string, unknown>;
    assert.equal(summary.total, 10);
  });

  it("supports selecting one benchmark case by id", () => {
    const output = runCliWithoutSession([
      "benchmark",
      "model",
      "anthropic/claude-haiku-4-5-20251001",
      "--dry-run",
      "--suite",
      "quick",
      "--case",
      "quick-image-brandenburger-tor",
      "--json",
    ]);
    const data = JSON.parse(output) as Record<string, unknown>;
    const summary = data.summary as Record<string, unknown>;
    assert.equal(summary.total, 1);
    assert.equal(summary.skipped, 1);
  });

  it("rejects ambiguous multiple models without compare", () => {
    const result = runCliWithoutSessionResult([
      "benchmark",
      "model",
      "google/gemini-3.5-flash",
      "google/gemini-3-flash-preview",
      "--dry-run",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Multiple target models require --compare/);
  });

  it("rejects invalid extensive sizes", () => {
    const result = runCliWithoutSessionResult([
      "benchmark",
      "model",
      "google/gemini-3.5-flash",
      "--dry-run",
      "--suite",
      "extensive",
      "--extensive-size",
      "7",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--extensive-size must be 5, 10, or 20/);
  });

  it("refuses benchmarks when pricing metadata is unavailable", () => {
    const result = runCliWithoutSessionResult([
      "benchmark",
      "model",
      "missing/model",
      "--dry-run",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /pricing metadata is unavailable/);
  });

  it("requires explicit spend confirmation for live runs before login checks", () => {
    const result = runCliWithoutSessionResult([
      "benchmark",
      "model",
      "google/gemini-3.5-flash",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--confirm-spend-credits/);
  });
});

describe("plans command", () => {
  it("is listed in global help and prints contextual help", () => {
    assert.match(runCli(["help"]), /openmates plans \[--help\]/);
    const output = runCli(["plans", "--help"]);
    assert.match(output, /openmates plans create --goal <goal> --project <id>/);
    assert.match(output, /Every newly created Plan requires at least one Project link via --project/);
    assert.match(output, /openmates plans <plan-id\|short-id> add-to-project <project-id>/);
    assert.match(output, /openmates plans <plan-id\|short-id> remove-from-project <project-id>/);
    assert.match(output, /openmates plans checks evidence <plan-id\|short-id>/);
    assert.match(output, /openmates chats <chat-id> plans list/);
  });

  // contract-test: direct surface=cli assertions=plans.project-links.encrypted
  it("rejects Plan creation without a Project before login or API access", () => {
    const result = runCliWithoutSessionResult(["plans", "create", "--goal", "Ship it"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Creating a Plan requires --project <id>/);

    const askResult = runCliWithoutSessionResult(["plans", "ask", "Create a launch Plan"]);
    assert.notEqual(askResult.status, 0);
    assert.match(askResult.stderr, /Creating a Plan requires --project <id>/);
  });
});

describe("remote-access command", () => {
  it("is listed in global help and prints contextual help", () => {
    assert.match(runCli(["help"]), /openmates remote-access \[--path <folder>\]/);
    const output = runCli(["remote-access", "--help"]);
    assert.match(output, /openmates remote-access \[--path <folder>\]/);
    assert.match(output, /remains connected in the foreground/);
    assert.doesNotMatch(output, /remote-access start/);
    assert.doesNotMatch(output, /remote-access status/);
    assert.doesNotMatch(output, /remote-access search/);
    assert.doesNotMatch(output, /encrypted-display-name/);
    assert.doesNotMatch(output, /encrypted-metadata/);
    assert.doesNotMatch(output, /--source-id/);
    assert.match(output, /--project <slug\|id\|new>/);
    assert.match(output, /--write-policy apply_and_show\|always_ask/);
    assert.match(output, /Repeated --path values replace default discovery/);
  });

  it("rejects obsolete internal flags and public lifecycle subcommands", () => {
    const tempHome = join(tmpdir(), `openmates-cli-remote-access-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const repo = join(tempHome, "repo");
    mkdirSync(repo, { recursive: true });
    const env = { HOME: tempHome, USERPROFILE: tempHome };

    try {
      const obsoleteFlag = spawnSync(
        "node",
        ["dist/cli.js", "remote-access", "--path", repo, "--encrypted-metadata", "ciphertext"],
        { cwd: PACKAGE_ROOT, encoding: "utf-8", env: { ...process.env, TERM: "dumb", ...env }, timeout: 15_000 },
      );
      assert.notEqual(obsoleteFlag.status, 0);
      assert.match(obsoleteFlag.stderr, /Unsupported remote-access option: --encrypted-metadata/);

      for (const legacySubcommand of ["start", "status", "search", "stop"]) {
        const result = spawnSync("node", ["dist/cli.js", "remote-access", legacySubcommand, "--json"], {
          cwd: PACKAGE_ROOT,
          encoding: "utf-8",
          env: { ...process.env, TERM: "dumb", ...env },
          timeout: 15_000,
        });
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /does not accept public subcommands/);
      }
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });
});

describe("projects deterministic commands", () => {
  it("documents CRUD, item/source navigation, and CLI-only requester commands", () => {
    const output = runCli(["projects", "--help"]);
    for (const command of [
      "projects list",
      "projects show",
      "projects open",
      "projects create",
      "projects update",
      "projects archive",
      "projects unarchive",
      "projects delete",
      "projects items list",
      "projects items remove",
      "projects sources list",
      "projects sources remove",
      "projects files list",
      "projects files search",
      "projects files read",
    ]) assert.match(output, new RegExp(command.replaceAll(" ", "\\s+")));
    assert.match(output, /--personal\|--team <team>/);
    assert.match(output, /live file requests require an explicit context/i);
    assert.match(output, /projects settings/);
    assert.match(output, /focus activate\|deactivate --chat <chat-id>/);
    assert.match(output, /command-resources enable\|disable writable\|network\|credential/);
    assert.match(output, /command stop <execution-id> --chat <chat-id>/);
    assert.match(output, /--write-policy apply_and_show\|always_ask/);
    assert.doesNotMatch(output, /LLM|fallback to chat/i);
  });

  // contract-test: supporting surface=cli assertions=projects.files.write-policy-setup
  it("requires an explicit write policy for non-interactive Project creation", () => {
    const result = runCliWithoutSessionResult(["projects", "create", "Garden notes", "--json"]);
    assert.notEqual(result.status, 0);
    assert.deepEqual(JSON.parse(result.stderr.trim()), {
      error: {
        code: "write_policy_required",
        message: "Project creation requires --write-policy apply_and_show|always_ask in non-interactive mode.",
      },
    });
  });

  // contract-test: supporting surface=cli assertions=projects.focus.existing-instructions
  it("imports root AGENTS.md before CLAUDE.md and supports case variants", () => {
    const root = mkdtempSync(join(tmpdir(), "openmates-project-instructions-"));
    try {
      writeFileSync(join(root, "CLAUDE.md"), "claude instructions\n");
      writeFileSync(join(root, "agents.MD"), "agents instructions\n");
      assert.deepEqual(readRootProjectInstructions(root), {
        instructions: "agents instructions\n",
        source: "agents.MD",
      });
      rmSync(join(root, "agents.MD"));
      assert.deepEqual(readRootProjectInstructions(root), {
        instructions: "claude instructions\n",
        source: "CLAUDE.md",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // contract-test: supporting surface=cli assertions=projects.focus.default-owned
  it("builds a private default focus for an empty Project", () => {
    const focus = buildProjectDefaultFocus("Garden notes");
    assert.match(focus.focus_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(focus.name, "Work on Garden notes");
    assert.equal(focus.source, "generated");
    assert.match(focus.instructions, /Garden notes/);
  });

  // contract-test: supporting surface=cli assertions=projects.focus.default-owned
  it("recognizes direct Project mentions without treating case variants as conflicts", () => {
    assert.deepEqual(
      extractExplicitProjectMentions("Work in @project:garden and continue @project:Garden."),
      ["Garden"],
    );
    assert.deepEqual(
      extractExplicitProjectMentions("Compare @project:garden with @project:orchard."),
      ["garden", "orchard"],
    );
  });

  // contract-test: supporting surface=cli assertions=projects.files.write-policy-setup
  it("renders exact Project write proposals without emitting terminal controls", () => {
    const createOutput = renderProjectWriteApprovalRequest({
      projectId: "project-1",
      chatId: "chat-1",
      mutation: {
        operation: "create_file",
        operation_id: "operation-1",
        path: "notes\u001b[2J.md",
        expected_base: null,
        content: "first\n\u001b]0;unsafe\u0007second",
      },
    });
    assert.match(createOutput, /Operation: create_file/);
    assert.match(createOutput, /Content:\nfirst\n\\u001b\]0;unsafe\\u0007second/);
    // Security assertion intentionally searches for raw terminal control bytes.
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(createOutput, /[\u001b\u0007]/);

    const updateOutput = renderProjectWriteApprovalRequest({
      projectId: "project-1",
      chatId: "chat-1",
      mutation: {
        operation: "update_file",
        operation_id: "operation-2",
        path: "notes.md",
        expected_base: "a".repeat(64),
        patch: "@@ -1 +1 @@\n-old\n+new",
      },
    });
    assert.match(updateOutput, /Operation: update_file/);
    assert.match(updateOutput, /Expected base: a{64}/);
    assert.match(updateOutput, /Patch:\n@@ -1 \+1 @@\n-old\n\+new/);
  });

  it("labels remote command output as inert and bounds terminal display", () => {
    const output = renderRemoteCommandEvent({
      execution_id: "execution-1",
      sequence: 3,
      event_kind: "output",
      status: "running",
      payload: { text: `start\u001b[2J${"x".repeat(24_100)}` },
    });
    assert.match(output, /^Unreviewed command output \(inert\) execution-1 #3:/);
    assert.match(output, /characters omitted/);
    // eslint-disable-next-line no-control-regex -- Raw escape bytes must not reach inert terminal output.
    assert.doesNotMatch(output, /\u001b/);

    const terminal = renderRemoteCommandEvent({
      execution_id: "execution-1",
      sequence: 4,
      event_kind: "terminal",
      status: "failed",
      payload: { error_message: "failed\u001b[31m" },
    });
    assert.match(terminal, /Command failed/);
    // eslint-disable-next-line no-control-regex -- Raw escape bytes must not reach terminal status output.
    assert.doesNotMatch(terminal, /\u001b/);
  });

  it("returns JSON-safe confirmation and live-context errors before network access", () => {
    const deletion = runCliWithoutSessionResult(["projects", "delete", "project-1", "--json"]);
    assert.notEqual(deletion.status, 0);
    assert.deepEqual(JSON.parse(deletion.stderr.trim()), {
      error: { code: "confirmation_required", message: "Project deletion requires --confirm <exact-project-id>." },
    });

    const requester = runCliWithoutSessionResult(["projects", "files", "list", "project-1", "--json"]);
    assert.notEqual(requester.status, 0);
    assert.deepEqual(JSON.parse(requester.stderr.trim()), {
      error: { code: "context_confirmation_required", message: "Live file requests require --personal or --team <team>." },
    });

    const sourceRemoval = runCliWithoutSessionResult(["projects", "sources", "remove", "project-1", "--source", "source-1", "--json"]);
    assert.notEqual(sourceRemoval.status, 0);
    assert.deepEqual(JSON.parse(sourceRemoval.stderr.trim()), {
      error: { code: "confirmation_required", message: "Project source removal requires --confirm <source-id>." },
    });
  });

  it("rejects mismatched exact confirmations", async () => {
    await assert.rejects(
      requireExactConfirmation("Project deletion", "project-1", { confirm: "project-2", json: true }),
      (error: Error & { code?: string }) =>
        error.code === "confirmation_mismatch"
        && error.message === "Project deletion confirmation must exactly match 'project-1'.",
    );
  });

  it("resolves duplicate membership rows for the same canonical Team", async () => {
    const client = {
      listTeams: async () => [
        { team_id: "team-1", slug: "shared" },
        { team_id: "team-1", slug: "shared" },
      ],
    };

    assert.deepEqual(
      await resolveProjectContext(client as never, { team: "shared" }, false),
      { teamId: "team-1" },
    );
  });

  it("rejects genuinely different Teams sharing a slug", async () => {
    const client = {
      listTeams: async () => [
        { team_id: "team-1", slug: "shared" },
        { team_id: "team-2", slug: "shared" },
      ],
    };

    await assert.rejects(
      resolveProjectContext(client as never, { team: "shared" }, false),
      (error: Error & { code?: string }) => error.code === "ambiguous_team",
    );
  });
});

// contract-test: supporting surface=cli assertions=workflows.execution.lifecycle-visible,workflows.surface.semantic-parity,cli.surface.semantic-parity
describe("workflow run wait delivery acknowledgement", () => {
  const run = (deliveries: Record<string, unknown> = {}, status = "completed") => ({
    id: "run-under-test", workflow_id: "workflow-under-test", version_id: "version-1",
    trigger_type: "manual", status, output_summary: { deliveries },
  });
  const delivery = (status: string) => ({ delivery_id: "delivery-under-test", status, client_persisted: status === "acknowledged" });
  const timing = { timeoutMs: 1000, pollIntervalMs: 1, syncIntervalMs: 3 };

  it("waits through a claimed delivery until this run is acknowledged without redispatch", async () => {
    let syncs = 0;
    const reads: string[] = [];
    const client = {
      getWorkflowRun: async (workflowId: string, runId: string) => {
        reads.push(`${workflowId}/${runId}`);
        return run({ report: delivery(syncs >= 2 ? "acknowledged" : "claimed") });
      },
      ensureSynced: async (...args: unknown[]) => {
        assert.deepEqual(args, [true, [], { personal: true }]);
        syncs += 1;
      },
    };
    const result = await waitForWorkflowRun(client as never, "workflow-under-test", run({}, "running") as never, timing);
    assert.equal((result.output_summary!.deliveries as Record<string, { status: string }>).report.status, "acknowledged");
    assert.equal(syncs, 2);
    assert(reads.every(id => id === "workflow-under-test/run-under-test"));
  });

  it("skips chat sync when this run selected no delivery", async () => {
    const client = {
      getWorkflowRun: async () => run(),
      ensureSynced: async () => { throw new Error("unrelated old delivery must not be synced"); },
    };
    const result = await waitForWorkflowRun(client as never, "workflow-under-test", run() as never, timing);
    assert.equal(result.status, "completed");
  });

  it("does not mistake encrypted persistence for acknowledgement and reports terminal delivery failure", async () => {
    for (const status of ["cancelled", "expired"]) {
      const client = {
        getWorkflowRun: async () => run({ report: { ...delivery(status), client_persisted: true } }),
        ensureSynced: async () => { throw new Error("terminal delivery must not be claimed"); },
      };
      await assert.rejects(waitForWorkflowRun(client as never, "workflow-under-test", run() as never, timing), new RegExp(`chat delivery.*${status}`));
    }
  });

  it("bounds pending delivery retries and preserves the sync failure in its timeout", async () => {
    const client = {
      getWorkflowRun: async () => run({ report: delivery("claimed") }),
      ensureSynced: async () => { throw new Error("delivery_conflict"); },
    };
    await assert.rejects(
      waitForWorkflowRun(client as never, "workflow-under-test", run() as never, { ...timing, timeoutMs: 20 }),
      /waiting for chat delivery acknowledgement.*same --idempotency-key.*delivery_conflict/,
    );
  });
});

describe("workflows command", () => {
  // contract-test: direct surface=cli assertions=workflows.chat.embedded-lifecycle,workflows.chat.invocation
  it("inspects and saves a chat-owned workflow by full ID while library search stays hidden", async () => {
    const workflowId = "64138e71-85e2-5cd0-b840-7769da30532c";
    const tempHome = mkdtempSync(join(tmpdir(), "openmates-chat-workflow-"));
    const stateDir = join(tempHome, ".openmates");
    mkdirSync(stateDir, { recursive: true });
    const requests: string[] = [];
    const workflow = { id: workflowId, title: "Chat workflow", lifecycle: "chat_embed", status: "disabled", enabled: false, current_version_id: "version-1", created_at: 1, updated_at: 1, graph: { version: 1, trigger_node_id: null, nodes: [], edges: [] } };
    const server = createServer(async (request, response) => {
      const url = request.url ?? "";
      requests.push(`${request.method} ${url}`);
      if (url === "/v1/workflows" && request.method === "GET") writeJson(response, { workflows: [] });
      else if (url === `/v1/workflows/${workflowId}` && request.method === "GET") writeJson(response, { workflow });
      else if (url === `/v1/workflows/${workflowId}/runs/run-1` && request.method === "GET") writeJson(response, { run: { id: "run-1", workflow_id: workflowId, version_id: "version-1", trigger_type: "manual", status: "completed" } });
      else if (url === `/v1/workflows/${workflowId}/save-as-reusable` && request.method === "POST") {
        assert.equal(request.headers["idempotency-key"], "stable-copy");
        writeJson(response, { workflow: { ...workflow, id: "wf-copy", lifecycle: "persisted" } });
      } else writeJsonStatus(response, 404, { error: "Unexpected request" });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const apiUrl = `http://127.0.0.1:${address.port}`;
    writeFileSync(join(stateDir, "session.json"), JSON.stringify({
      apiUrl, sessionId: "session-1", wsToken: "ws-token", cookies: { auth_refresh_token: "refresh-token" },
      masterKeyExportedB64: Buffer.alloc(32).toString("base64"), hashedEmail: "hashed-email", userEmailSalt: "salt",
      createdAt: Date.now(), authorizerDeviceName: "test-device", autoLogoutMinutes: null,
    }));
    try {
      const env = { HOME: tempHome, USERPROFILE: tempHome };
      assert.equal(JSON.parse(await runCliAsync(["workflows", "run-show", workflowId, "run-1", "--json", "--api-url", apiUrl], env)).id, "run-1");
      assert.equal(JSON.parse(await runCliAsync(["workflows", "show", workflowId, "--json", "--api-url", apiUrl], env)).id, workflowId);
      assert.equal(JSON.parse(await runCliAsync(["workflows", "save-as-reusable", workflowId, "--idempotency-key", "stable-copy", "--json", "--api-url", apiUrl], env)).id, "wf-copy");
      assert.equal(requests.includes("GET /v1/workflows"), false, "full IDs must bypass reusable-library lookup");
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempHome, { recursive: true, force: true });
    }
  });
  it("is listed in global help and prints contextual help", () => {
    assert.match(runCli(["help"]), /openmates workflows \[--help\]/);
    const output = runCli(["workflows", "--help"]);
    assert.match(output, /openmates workflows list \[--json\]/);
    assert.match(output, /openmates workflows export <workflow-id>/);
    assert.match(output, /openmates workflows import --file <path.workflow.yml>/);
    assert.match(output, /openmates workflows <workflow-id> add-to-project <project-id>/);
    assert.match(output, /openmates workflows <workflow-id> remove-from-project <project-id>/);
    assert.match(output, /openmates workflows input <text>/);
    assert.match(output, /openmates workflows input-follow-up <session-id> <text>/);
    assert.match(output, /openmates workflows run <workflow-id>/);
    assert.match(output, /openmates workflows run-once/);
    assert.match(output, /openmates workflows save-as-reusable/);
    assert.match(output, /--source-chat <id>/);
    assert.match(output, /--return-outputs/);
    assert.match(output, /--wait waits up to three minutes for this run and its selected chat deliveries/);
  });

  it("accepts documented idempotency-key flag for workflow runs", () => {
    const result = runCliWithoutSessionResult([
      "workflows",
      "run",
      "wf-test",
      "--idempotency-key",
      "stable-test-key",
      "--json",
    ]);

    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stderr, /Missing --idempotency-key/);
    assert.match(result.stderr, /Not logged in|login/i);
  });

  // contract-test: direct surface=cli assertions=workflows.portability.definition-roundtrip,workflows.portability.private-content-boundary,workflows.portability.disabled-validated-import,workflows.portability.cli-commands
  it("exports a portable YAML graph and imports it as a disabled workflow", async () => {
    const tempHome = mkdtempSync(join(tmpdir(), "openmates-workflow-file-"));
    const stateDir = join(tempHome, ".openmates");
    mkdirSync(stateDir, { recursive: true });
    const requests: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    const graph = {
      version: 1,
      trigger_node_id: "start",
      nodes: [
        { id: "start", type: "manual_trigger", config: {} },
        { id: "notify", type: "send_notification", config: { text: "Done" }, input_mapping: { text: "start.output" }, ui: { x: 120, y: 40 } },
      ],
      edges: [{ from: "start", to: "notify" }],
      variables: { label: "daily" },
      limits: { max_steps: 8 },
      ui_layout: { zoom: 1 },
    };
    const workflow = { id: "wf-portable", title: "Morning / Brief", description: "Daily update", status: "disabled", enabled: false, current_version_id: "version-1", created_at: 1, updated_at: 1, run_content_retention: "none", graph };
    const server = createServer(async (request, response) => {
      const url = request.url ?? "";
      let body: Record<string, unknown> | undefined;
      if (request.method === "POST") body = await readJsonBody(request);
      requests.push({ method: request.method ?? "", url, body });
      if (url === "/v1/workflows" && request.method === "GET") writeJson(response, { workflows: [workflow] });
      else if (url === "/v1/workflows/wf-portable" && request.method === "GET") writeJson(response, { workflow });
      else if (url === "/v1/workflows/file-import" && request.method === "POST") writeJson(response, { workflow: { ...workflow, id: "wf-imported", binding_requirements: body?.binding_requirements, completed_binding_requirements: [] } });
      else writeJsonStatus(response, 404, { error: "Unexpected request" });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const apiUrl = `http://127.0.0.1:${address.port}`;
    writeFileSync(join(stateDir, "session.json"), JSON.stringify({
      apiUrl,
      sessionId: "session-1",
      wsToken: "ws-token",
      cookies: { auth_refresh_token: "refresh-token" },
      masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
      hashedEmail: "hashed-email",
      userEmailSalt: "salt",
      createdAt: Date.now(),
      authorizerDeviceName: "test-device",
      autoLogoutMinutes: null,
    }));
    try {
      const file = join(tempHome, "morning.workflow.yml");
      const env = { HOME: tempHome, USERPROFILE: tempHome };
      await runCliAsync(["workflows", "export", "wf-portable", "--output", file, "--api-url", apiUrl], env);
      const exported = parseYaml(readFileSync(file, "utf8")) as Record<string, unknown>;
      assert.equal(exported.format, "openmates-workflow");
      assert.equal(exported.format_version, 1);
      assert.equal((exported.workflow as Record<string, unknown>).title, workflow.title);
      assert.equal((exported.workflow as Record<string, unknown>).run_content_retention, "none");
      assert.deepEqual(((exported.workflow as Record<string, unknown>).graph as Record<string, unknown>).edges, [{ from: "step_1", to: "step_2" }]);
      assert.equal(JSON.stringify(exported).includes("wf-portable"), false);
      const imported = JSON.parse(await runCliAsync(["workflows", "import", "--file", file, "--json", "--api-url", apiUrl], env)) as { workflow: { id: string; enabled: boolean } };
      assert.equal(imported.workflow.id, "wf-imported");
      assert.equal(imported.workflow.enabled, false);
      assert.deepEqual(requests.find((item) => item.url === "/v1/workflows/file-import")?.body, exported);

      const malformed = join(tempHome, "invalid.workflow.yml");
      writeFileSync(malformed, "format: openmates-workflow\nformat: openmates-workflow\n");
      await assert.rejects(runCliAsync(["workflows", "import", "--file", malformed, "--api-url", apiUrl], env), /Invalid workflow YAML/);
      writeFileSync(malformed, "format: openmates-workflow\nformat_version: 2\nworkflow: {}\nbinding_requirements: []\n");
      await assert.rejects(runCliAsync(["workflows", "import", "--file", malformed, "--api-url", apiUrl], env), /version|Version/);
      assert.equal(requests.filter((item) => item.url === "/v1/workflows/file-import").length, 1);

      for (const teamFlag of ["--team", "--team-id"]) {
        await assert.rejects(
          runCliAsync(["workflows", "import", "--file", file, teamFlag, "team-1", "--api-url", apiUrl], env),
          /Workflow file import creates a Personal Workflow/,
        );
      }
      const sessionPath = join(stateDir, "session.json");
      const session = JSON.parse(readFileSync(sessionPath, "utf8")) as Record<string, unknown>;
      writeFileSync(sessionPath, JSON.stringify({ ...session, activeTeamId: "team-1" }));
      await assert.rejects(
        runCliAsync(["workflows", "import", "--file", file, "--api-url", apiUrl], env),
        /Workflow file import creates a Personal Workflow/,
      );
      assert.equal(requests.filter((item) => item.url === "/v1/workflows/file-import").length, 1);
      await runCliAsync(["workflows", "import", "--file", file, "--personal", "--api-url", apiUrl], env);
      assert.equal(requests.filter((item) => item.url === "/v1/workflows/file-import").length, 2);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempHome, { recursive: true, force: true });
    }
  });
});

describe("account interest commands", () => {
  it("lists account interest commands in settings help", () => {
    const output = runCliWithoutSession(["settings", "account", "interests", "help"]);
    assert.match(output, /account interests list/);
    assert.match(output, /account interests set/);
    assert.match(output, /account interests clear/);
  });

  it("normalizes interest tag IDs and rejects unknown values", () => {
    assert.deepEqual(
      normalizeInterestTagIds(["software_development", "run_code", "software_development"]),
      ["software_development"],
    );
    assert.deepEqual(normalizeInterestTagIds(["marketing_sales", "finance"]), [
      "marketing",
      "sales",
      "finance_bookkeeping",
      "personal_finances",
    ]);
    assert.ok(INTEREST_TAG_IDS.includes("privacy_personal_data"));
    assert.throws(
      () => normalizeInterestTagIds(["unknown_topic"]),
      /Unknown interest tag 'unknown_topic'/,
    );
  });
});

function docAssert(claimId: string, assertion: () => void): void {
  try {
    assertion();
  } catch (error) {
    if (error instanceof Error) {
      error.message = `[doc-assert:${claimId}] ${error.message}`;
    }
    throw error;
  }
}

async function runCliAsync(args: string[], env: Record<string, string> = {}): Promise<string> {
  const { stdout } = await execFileAsync("node", ["dist/cli.js", ...args], {
    cwd: PACKAGE_ROOT,
    encoding: "utf-8",
    env: { ...process.env, TERM: "dumb", ...env },
    timeout: 15_000,
  });
  return stdout;
}

async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}

function writeJson(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

function writeJsonStatus(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

const CODE_RUN_MOCK_ARTIFACTS = [{
  path: "outputs/summary.csv",
  normalized_path: "outputs/summary.csv",
  mime_type: "text/csv",
  kind: "data",
  size_bytes: 12,
  status: "available",
  download_url: "https://example.test/download/summary.csv",
}];

const CODE_RUN_MOCK_SKIPPED_ARTIFACTS = [{
  path: "outputs/.env",
  reason: "hidden_path",
}];

async function withCodeRunMockApi<T>(
  run: (params: { apiUrl: string; requests: Record<string, unknown>[]; getHeaders: () => Record<string, string | string[] | undefined> }) => T | Promise<T>,
  finalStatusOverrides: Record<string, unknown> = {},
): Promise<T> {
  const requests: Record<string, unknown>[] = [];
  let lastHeaders: Record<string, string | string[] | undefined> = {};
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/raw/main.py") {
        response.writeHead(200, { "Content-Type": "text/plain" });
        response.end("print('url')\n");
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/code/skills/run") {
        lastHeaders = request.headers;
        const body = await readJsonBody(request);
        requests.push(body);
        const firstRequest = (body.requests as Array<{ files?: Array<{ path?: string }> }>)[0];
        writeJson(response, {
          success: true,
          data: {
            results: [{
              execution_id: "exec-1",
              status: "queued",
              target_filename: "main.py",
              files: (firstRequest.files ?? []).map((file) => file.path),
              status_path: "/v1/code/run/exec-1",
              stream_path: "/v1/code/run/exec-1/stream",
              credits_per_minute: 5,
            }],
          },
        });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/code/run/exec-1") {
        lastHeaders = request.headers;
        writeJson(response, {
          status: "finished",
          exit_code: 0,
          output: "ok\n",
          artifacts: CODE_RUN_MOCK_ARTIFACTS,
          skipped_artifacts: CODE_RUN_MOCK_SKIPPED_ARTIFACTS,
          ...finalStatusOverrides,
        });
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await run({ apiUrl: `http://127.0.0.1:${address.port}`, requests, getHeaders: () => lastHeaders });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function withAnonymousMockApi<T>(
  run: (params: { apiUrl: string; requests: Record<string, unknown>[]; tempHome: string }) => T | Promise<T>,
): Promise<T> {
  const requests: Record<string, unknown>[] = [];
  const tempHome = join(tmpdir(), `openmates-cli-anonymous-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(tempHome, { recursive: true });
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/v1/anonymous/free-usage/status") {
        writeJson(response, {
          active: true,
          reason: null,
          reset_at: "2026-06-17T00:00:00+00:00",
          cta: "Sign up to keep using OpenMates",
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/anonymous/chat/stream") {
        const body = await readJsonBody(request);
        requests.push(body);
        writeJson(response, {
          status: "completed",
          chatId: body.client_chat_id,
          messageId: body.client_message_id,
          assistant: "anonymous inference ok",
          category: "general_knowledge",
          modelName: "test-model",
          followUpSuggestions: [],
        });
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await run({ apiUrl: `http://127.0.0.1:${address.port}`, requests, tempHome });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

const SDK_CHAT_TEST_ID = "11111111-2222-4333-8444-555555555555";

async function withSdkChatMockApi<T>(
  run: (params: {
    apiUrl: string;
    apiKey: string;
    requests: Array<{ method?: string; url?: string; body?: Record<string, unknown> }>;
  }) => T | Promise<T>,
): Promise<T> {
  const apiKey = "sk-cli-chat-test";
  const requests: Array<{ method?: string; url?: string; body?: Record<string, unknown> }> = [];

  const server = createServer(async (request, response) => {
    try {
      if (request.url?.startsWith("/v1/sdk/") && request.headers.authorization !== `Bearer ${apiKey}`) {
        writeJsonStatus(response, 401, { detail: "missing api key" });
        return;
      }

      if (request.method === "POST" && request.url === "/v1/sdk/chats") {
        const body = await readJsonBody(request);
        requests.push({ method: request.method, url: request.url, body });
        writeJson(response, {
          persistent: false,
          chat_id: null,
          response: {
            content: "api-key stateless chat ok",
            raw: { success: true, data: { model: "test-model", category: "general_knowledge" } },
          },
        });
        return;
      }

      if (request.method === "GET" && request.url?.startsWith("/v1/sdk/chats?")) {
        requests.push({ method: request.method, url: request.url });
        writeJson(response, { chats: [] });
        return;
      }

      if (request.method === "GET" && request.url?.startsWith(`/v1/sdk/chats/${SDK_CHAT_TEST_ID}/messages`)) {
        requests.push({ method: request.method, url: request.url });
        writeJson(response, {
          chat: { id: SDK_CHAT_TEST_ID, title: "Windowed chat" },
          messages: [{ id: "message-1", chat_id: SDK_CHAT_TEST_ID, role: "assistant", content: "latest window", created_at: 1 }],
          has_more_before: true,
        });
        return;
      }

      if (request.method === "GET" && request.url === `/v1/sdk/chats/${SDK_CHAT_TEST_ID}`) {
        requests.push({ method: request.method, url: request.url });
        writeJson(response, {
          chat: { id: SDK_CHAT_TEST_ID, title: "Full chat" },
          messages: [{ id: "message-1", chat_id: SDK_CHAT_TEST_ID, role: "assistant", content: "full history", created_at: 1 }],
        });
        return;
      }

      if (request.method === "DELETE" && request.url?.startsWith("/v1/sdk/chats/")) {
        requests.push({ method: request.method, url: request.url });
        writeJson(response, { deleted: true });
        return;
      }

      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await run({ apiUrl: `http://127.0.0.1:${address.port}`, apiKey, requests });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function withSdkChatDeniedAiAskMockApi<T>(
  run: (params: {
    apiUrl: string;
    apiKey: string;
    requests: Array<{ method?: string; url?: string; body?: Record<string, unknown> }>;
  }) => T | Promise<T>,
): Promise<T> {
  const apiKey = "sk-cli-chat-fallback-test";
  const requests: Array<{ method?: string; url?: string; body?: Record<string, unknown> }> = [];

  const server = createServer(async (request, response) => {
    try {
      if (request.headers.authorization !== `Bearer ${apiKey}`) {
        writeJsonStatus(response, 401, { detail: "missing api key" });
        return;
      }

      if (request.method === "POST" && request.url === "/v1/sdk/chats") {
        const body = await readJsonBody(request);
        requests.push({ method: request.method, url: request.url, body });
        writeJsonStatus(response, 403, { detail: { error: "missing_scope", missing_scope: "chat:create_incognito" } });
        return;
      }

      if (request.method === "POST" && request.url === "/v1/apps/ai/skills/ask") {
        const body = await readJsonBody(request);
        requests.push({ method: request.method, url: request.url, body });
        writeJson(response, {
          choices: [{ message: { content: "fallback ai ask ok" } }],
        });
        return;
      }

      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await run({ apiUrl: `http://127.0.0.1:${address.port}`, apiKey, requests });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function withLearningModeMockApi<T>(
  run: (params: { apiUrl: string; requests: Array<{ method: string; url: string; body?: Record<string, unknown> }>; tempHome: string }) => T | Promise<T>,
): Promise<T> {
  const requests: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const tempHome = join(tmpdir(), `openmates-cli-learning-mode-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const stateDir = join(tempHome, ".openmates");
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl: "http://127.0.0.1:0",
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  const server = createServer(async (request, response) => {
    try {
      if (request.url?.startsWith("/v1/learning-mode")) {
        assert.match(String(request.headers.cookie ?? ""), /auth_refresh_token=refresh-token/);
      }

      if (request.method === "GET" && request.url === "/v1/learning-mode") {
        requests.push({ method: request.method, url: request.url });
        writeJson(response, {
          enabled: true,
          age_group: "13_15",
          collaborative_build: true,
          failed_attempts: 1,
          deactivation_blocked_until: null,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/learning-mode/collaborative") {
        const body = await readJsonBody(request);
        requests.push({ method: request.method, url: request.url, body });
        writeJson(response, {
          enabled: true,
          age_group: "16_18",
          collaborative_build: body.enabled,
          failed_attempts: 0,
          deactivation_blocked_until: null,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/learning-mode/activate") {
        const body = await readJsonBody(request);
        requests.push({ method: request.method, url: request.url, body });
        writeJson(response, {
          enabled: true,
          age_group: body.age_group,
          failed_attempts: 0,
          deactivation_blocked_until: null,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/learning-mode/deactivate") {
        const body = await readJsonBody(request);
        requests.push({ method: request.method, url: request.url, body });
        writeJson(response, {
          enabled: false,
          age_group: null,
          failed_attempts: 0,
          deactivation_blocked_until: null,
        });
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  try {
    return await run({ apiUrl, requests, tempHome });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withReportIssueMockApi<T>(
  run: (params: { apiUrl: string; requests: Array<{ method: string; url: string; body?: Record<string, unknown> }>; tempHome: string }) => T | Promise<T>,
): Promise<T> {
  const requests: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const tempHome = join(tmpdir(), `openmates-cli-report-issue-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const stateDir = join(tempHome, ".openmates");
  mkdirSync(stateDir, { recursive: true });

  const server = createServer(async (request, response) => {
    try {
      if (request.url?.startsWith("/v1/settings/issues")) {
        assert.match(String(request.headers.cookie ?? ""), /auth_refresh_token=refresh-token/);
      }

      if (request.method === "POST" && request.url === "/v1/settings/issues") {
        const body = await readJsonBody(request);
        requests.push({ method: request.method, url: request.url, body });
        writeJson(response, {
          success: true,
          message: "Issue report submitted successfully.",
          issue_id: "a3d966e2-3d50-4f3a-b208-31ee218afe12",
          short_issue_id: "K7M2Q",
          screenshot_uploaded: false,
        });
        return;
      }

      if (request.method === "GET" && request.url === "/v1/settings/issues/K7M2Q/status") {
        requests.push({ method: request.method, url: request.url });
        writeJson(response, {
          id: "a3d966e2-3d50-4f3a-b208-31ee218afe12",
          short_issue_id: "K7M2Q",
          has_screenshot: false,
          has_yaml_report: true,
          processed: true,
        });
        return;
      }

      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "ws-token",
    cookies: { auth_refresh_token: "refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  try {
    return await run({ apiUrl, requests, tempHome });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withEmbedVersionsMockApi<T>(
  run: (params: { apiUrl: string; requests: string[] }) => T | Promise<T>,
): Promise<T> {
  const requests: string[] = [];
  const embedId = "12345678-1234-1234-1234-123456789abc";
  const server = createServer(async (request, response) => {
    requests.push(`${request.method} ${request.url}`);
    if (request.method === "GET" && request.url === `/v1/embeds/${embedId}/versions`) {
      writeJson(response, {
        embed_id: embedId,
        current_version: 3,
        readonly: false,
        versions: [
          { version_number: 1, created_at: 1760000000, has_snapshot: true, has_patch: false },
          { version_number: 2, created_at: 1760000100, has_snapshot: false, has_patch: true },
          { version_number: 3, created_at: 1760000200, has_snapshot: false, has_patch: true },
        ],
      });
      return;
    }
    if (request.method === "GET" && request.url === `/v1/embeds/${embedId}/versions/1?capability=bounded-v1`) {
      writeJson(response, {
        embed_id: embedId,
        version_number: 1,
        current_version: 3,
        readonly: false,
        content: "def calculate_average(values):\n    return sum(values) / len(values)",
      });
      return;
    }
    if (request.method === "POST" && request.url === `/v1/embeds/${embedId}/versions/1/restore`) {
      writeJson(response, {
        embed_id: embedId,
        restored_from_version: 1,
        version_number: 4,
        content_hash: "hash-4",
        content: "def calculate_average(values):\n    return sum(values) / len(values)",
      });
      return;
    }
    if (request.method === "POST" && request.url === `/v1/embeds/${embedId}/versions/2/restore`) {
      writeJsonStatus(response, 403, { detail: "Read-only shared history cannot be restored." });
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await run({ apiUrl: `http://127.0.0.1:${address.port}`, requests });
  } finally {
    server.close();
  }
}

async function withCodeRunStreamingMockApi<T>(
  run: (params: { apiUrl: string; tempHome: string; getStats: () => { rejected: number; accepted: number } }) => T | Promise<T>,
  rejectStreams = false,
): Promise<T> {
  const tempHome = join(tmpdir(), `openmates-cli-stream-${Date.now()}`);
  const stateDir = join(tempHome, ".openmates");
  const refreshToken = "raw-refresh-token";
  const stats = { rejected: 0, accepted: 0 };
  mkdirSync(stateDir, { recursive: true });
  const writeSession = (apiUrl: string) => writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
    apiUrl,
    sessionId: "session-1",
    wsToken: "old-ws-token",
    cookies: { auth_refresh_token: refreshToken },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    hashedEmail: "hashed-email",
    userEmailSalt: "salt",
    createdAt: Date.now(),
    authorizerDeviceName: "test-device",
    autoLogoutMinutes: null,
  })}\n`);

  const wss = new WebSocketServer({ noServer: true });
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "POST" && request.url === "/v1/auth/session") {
        writeJson(response, { success: true, ws_token: "fresh-ws-token" });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/code/skills/run") {
        await readJsonBody(request);
        writeJson(response, {
          success: true,
          data: {
            results: [{
              execution_id: "exec-stream",
              status: "queued",
              target_filename: "hello.py",
              files: ["hello.py"],
              status_path: "/v1/code/run/exec-stream",
              stream_path: "/v1/code/run/exec-stream/stream",
              credits_per_minute: 5,
            }],
          },
        });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/code/run/exec-stream") {
        writeJson(response, { status: "finished", exit_code: 0 });
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const token = url.searchParams.get("token");
    assert.equal(url.searchParams.get("sessionId"), "session-1");
    assert.equal(url.toString().includes(refreshToken), false, "Refresh tokens must stay out of stream URLs");
    if (rejectStreams || !["old-ws-token", "fresh-ws-token"].includes(token ?? "")) {
      stats.rejected += 1;
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    stats.accepted += 1;
    wss.handleUpgrade(request, socket, head, (ws) => {
      setImmediate(() => {
        ws.send(JSON.stringify({ type: "code_run_event", payload: { kind: "stdout", text: "STREAM_FALLBACK_OK\n" } }));
        ws.send(JSON.stringify({ type: "code_run_update", payload: { status: "finished", exit_code: 0 } }));
        setTimeout(() => ws.close(), 10);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeSession(apiUrl);
  try {
    return await run({ apiUrl, tempHome, getStats: () => stats });
  } finally {
    wss.close();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withSkillFormattingMockApi<T>(
  run: (params: { apiUrl: string; requests: Array<{ url: string; body: Record<string, unknown> }>; env: Record<string, string>; runCli: typeof runCliAsync }) => T | Promise<T>,
): Promise<T> {
  const tempHome = mkdtempSync(join(tmpdir(), "openmates-cli-skill-formatting-"));
  const stateDir = join(tempHome, ".openmates");
  mkdirSync(stateDir, { mode: 0o700 });
  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "POST" && request.url === "/v1/apps/home/skills/search") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: { results: [{ id: 1, results: [] }], provider: "ExampleHousingB" },
          credits_charged: 0,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/events/skills/search") {
        const body = await readJsonBody(request);
        const firstRequest = (body.requests as Array<{ query?: string }> | undefined)?.[0];
        if (firstRequest?.query === "no-match") {
          writeJson(response, {
            success: true,
            data: {
              results: [{
                id: 1,
                results: [],
                no_result_reason: "filtered_out",
                suggestions: ["Relax the date window", "Try a nearby city"],
              }],
              provider: "auto",
              error: null,
            },
            credits_charged: 0,
          });
          return;
        }
        writeJson(response, {
          success: true,
          data: {
            results: [{
              id: 1,
              results: [{
                type: "event_result",
                title: "Accessible Tech Gathering",
                description: "A very long event description that should not dominate default CLI output.",
                provider: "Gathering",
                date_start: "2026-06-13T14:00:00+02:00",
                date_end: "2026-06-13T16:00:00+02:00",
                venue: { name: "Community Hall", city: "Berlin" },
                fee: { amount: "0.00", currency: "EUR" },
                constraint_matches: { accessibility: "unknown" },
                hash: "event-hash",
                image_url: "https://example.test/image.jpg",
                url: "https://example.test/event",
              }],
            }],
            provider: "auto",
          },
          credits_charged: 30,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/code/skills/search_repos") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            provider: "GitHub",
            results: [{
              id: 1,
              query: "typescript authentication library",
              results: [{
                type: "repository_result",
                full_name: "example/auth-library",
                name: "auth-library",
                primary_language: "TypeScript",
                license_spdx_id: "MIT",
                html_url: "https://github.com/example/auth-library",
              }],
            }],
          },
          credits_charged: 5,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/code/skills/image_to_html") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            task_id: "task-image-html",
            embed_id: "embed-image-html",
            status: "processing",
            results: [{ task_id: "task-image-html", embed_id: "embed-image-html", status: "processing", reserved_credits: 500 }],
          },
          credits_charged: 0,
        });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/tasks/task-image-html") {
        writeJson(response, {
          task_id: "task-image-html",
          status: "completed",
          result: {
            status: "finished",
            embed_id: "embed-image-html",
            html: "<!doctype html><html><body>Generated</body></html>",
            usage: { model: "fake-gemini", credits_charged: 30, e2b_render_seconds: 1 },
          },
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/travel/skills/search_connections") {
        await readJsonBody(request);
        writeJson(response, {
          success: true,
          data: {
            results: [{
              id: 1,
              results: [{
                type: "connection",
                origin: "Berlin (BER)",
                destination: "Barcelona (BCN)",
                departure: "2026-07-10 13:50",
                arrival: "2026-07-10 16:35",
                duration: "2h 45m",
                stops: 0,
                total_price: "192",
                currency: "EUR",
                carriers: ["Vueling"],
                hash: "flight-hash",
                booking_token: "secret-booking-token",
                booking_context: { deep: "provider-context" },
                legs: [{ segments: [{ departure_latitude: 52.36, arrival_latitude: 41.29 }] }],
              }],
            }],
            provider: "Google Flights",
          },
          credits_charged: 25,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/travel/skills/search_stays") {
        await readJsonBody(request);
        writeJson(response, {
          success: true,
          data: {
            results: [{
              id: 1,
              results: [{
                type: "stay",
                name: "Budget Pool Hotel",
                overall_rating: 4.4,
                reviews: 1200,
                rate_per_night: "€172",
                amenities: ["Pool", "Free Wi-Fi"],
                property_token: "secret-property-token",
                images: [{ thumbnail: "https://example.test/thumb.jpg" }],
                nearby_places: [{ name: "Beach" }],
                hash: "stay-hash",
                link: "https://example.test/hotel",
              }],
            }],
            provider: "Google",
          },
          credits_charged: 25,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/shopping/skills/search_products") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            provider: "ExampleRetail",
            results: [{ id: 1, results: [{
              type: "product", title: "Compact Travel Bag", provider: "ExampleRetail",
              price_cents: 12890, currency: "EUR",
              purchase_url: "https://www.ExampleRetail.de/dp/TESTBAG001",
            }] }],
          },
          credits_charged: 0,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/fitness/skills/search_locations") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            provider: "ExampleFitness",
            results: [{
              id: "nearby",
              provider: "ExampleFitness",
              result_count: 1,
              filters: { query: "hiit", address: "Sorauer Str. 12", radius_km: 1, plan: "all" },
              summary: "Found 1 fitness source locations. Searched all fitness source plans.",
              results: [{
                id: "beat81-paul-lincke-ufer",
                provider: "ExampleFitness",
                venue_id: "beat81-paul-lincke-ufer",
                name: "BEAT81 - Paul-Lincke-Ufer",
                address: "Paul-Lincke-Ufer 19, 10999 Berlin",
                distance_km: 0.714,
                disciplines: ["HIIT", "Strength"],
                plans_required: ["Premium", "Max"],
                image_url: "https://example.test/fitness.jpg",
                lat: 52.493788701,
                lon: 13.430159621,
                url: "https://example.com/fixture",
              }],
            }],
            ignore_fields_for_inference: ["image_url", "lat", "lon"],
          },
          credits_charged: 5,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/fitness/skills/search_classes") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            provider: "ExampleFitness",
            results: [{
              id: "classes",
              provider: "ExampleFitness",
              result_count: 1,
              filters: { query: "yoga", address: "Sorauer Str. 12", radius_km: 1, plan: "all", attendance_mode: "onsite" },
              summary: "Found 1 fitness source classes in onsite mode. Searched all fitness source plans.",
              results: [{
                id: "appointment-1",
                provider: "ExampleFitness",
                appointment_id: "appointment-1",
                name: "Morning Yoga Flow",
                category: "Yoga",
                attendance_mode: "onsite",
                date: "2026-07-10",
                time_range: "07:30 - 08:30",
                venue_name: "Yoga Studio Kreuzberg",
                venue_address: "Oranienstr. 1, 10997 Berlin",
                distance_km: 0.9,
                spots_display: "5 spots left",
                plans_required: ["Classic", "Premium", "Max"],
                detail_url: "https://example.com/fixture",
                image_url: "https://example.test/class.jpg",
                venue_lat: 52.5,
                venue_lon: 13.4,
              }],
            }],
            ignore_fields_for_inference: ["image_url", "venue_lat", "venue_lon"],
          },
          credits_charged: 5,
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/tasks/skills/create") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            success: true,
            app_id: "tasks",
            skill_id: "create",
            result_count: 2,
            results: [
              { type: "task", task_id: "task-1", short_id: "TASK-1", title: "Draft checklist", status: "todo", assignee: "user" },
              { type: "task", task_id: "task-2", short_id: "TASK-2", title: "Draft announcement", status: "todo", assignee: "openmates" },
            ],
          },
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/tasks/skills/search") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            success: true,
            app_id: "tasks",
            skill_id: "search",
            status: "waiting_for_client",
            pending_client_search: { request_id: "task-search-request-1", notification_queued: true },
            results: [],
            result_count: 0,
          },
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/workflows/skills/create-or-modify") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            success: true,
            app_id: "workflows",
            skill_id: "create-or-modify",
            result_count: 1,
            results: [
              { type: "workflow", workflow_id: "workflow-1", title: "Morning weather", status: "draft" },
            ],
          },
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/workflows/skills/search") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        if (body.query === "vault-blocked") {
          writeJson(response, {
            success: true,
            data: {
              success: false,
              app_id: "workflows",
              skill_id: "search",
              results: [],
              result_count: 0,
              requires_connected_client: false,
              error: "Workflow encryption requires the user's Vault key id",
            },
          });
          return;
        }
        writeJson(response, {
          success: true,
          data: {
            success: true,
            app_id: "workflows",
            skill_id: "search",
            status: "finished",
            requires_connected_client: false,
            result_count: 2,
            results: [
              { type: "workflow", workflow_id: "workflow-1", title: "Morning weather", status: "enabled" },
              { type: "workflow", workflow_id: "workflow-2", title: "Weather digest", status: "draft" },
            ],
          },
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/models3d/skills/search") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            success: true,
            app_id: "models3d",
            skill_id: "search",
            status: "finished",
            provider: "ExampleModels",
            result_count: 1,
            results: [{
              id: 1,
              query: "benchy",
              providers: ["ExampleModels"],
              result_count: 1,
              results: [{
                type: "model_result",
                title: "Bench Boat",
                provider: "ExampleModels",
                source_page_url: "https://example.com/fixture",
                preview_image_url: "https://example.com/fixture",
                description: "A small calibration boat for printer tuning.",
                creator_name: "Creative Tools",
                published_at: "2024-01-02T03:04:05Z",
              }],
            }],
          },
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/design/skills/search_icons") {
        const body = await readJsonBody(request);
        requests.push({ url: request.url, body });
        writeJson(response, {
          success: true,
          data: {
            success: true,
            app_id: "design",
            skill_id: "search_icons",
            status: "finished",
            provider: "Iconify",
            result_count: 1,
            results: [{
              id: 1,
              query: "home",
              license_policy: "permissive",
              result_count: 1,
              results: [{
                type: "icon_result",
                icon_id: "lucide:home",
                prefix: "lucide",
                name: "home",
                display_name: "Home",
                collection_name: "Lucide",
                license_spdx: "ISC",
                width: 24,
                height: 24,
                palette: false,
                svg_path: "/v1/apps/design/icons/iconify/lucide/home.svg",
              }],
            }],
          },
        });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/apps/design/icons/iconify/lucide/home.svg") {
        requests.push({ url: request.url, body: null });
        response.writeHead(200, { "Content-Type": "image/svg+xml" });
        response.end(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="currentColor" d="M4 12h16v8H4z"/></svg>`);
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const apiUrl = `http://127.0.0.1:${address.port}`;
  writeFileSync(join(stateDir, "session.json"), JSON.stringify({
    apiUrl,
    sessionId: "skill-formatting-session",
    wsToken: "skill-formatting-ws-token",
    cookies: { auth_refresh_token: "skill-formatting-refresh-token" },
    masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
    masterKeyStorage: "plaintext",
    hashedEmail: "skill-formatting-account",
    userEmailSalt: "skill-formatting-salt",
    createdAt: Date.now(),
  }), { mode: 0o600 });
  const env = {
    HOME: tempHome,
    USERPROFILE: tempHome,
    OPENMATES_STATE_DIR: stateDir,
    OPENMATES_PROFILE: "",
    OPENMATES_API_KEY: "",
  };
  try {
    return await run({
      apiUrl,
      requests,
      env,
      runCli: (args, overrides = {}) => runCliAsync(args, { ...overrides, ...env }),
    });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function withFlatWeatherSkillMockApi<T>(
  run: (params: { apiUrl: string; requests: Record<string, unknown>[] }) => T | Promise<T>,
): Promise<T> {
  const requests: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/openapi.json") {
        writeJson(response, {
          paths: {
            "/v1/apps/weather/skills/rain_radar": {
              post: {
                requestBody: {
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/RainRadarRequest" },
                    },
                  },
                },
              },
            },
          },
          components: {
            schemas: {
              RainRadarRequest: {
                type: "object",
                properties: {
                  location: { type: "string", description: "German place name for the radar." },
                  radius_km: { type: "integer", default: 5 },
                },
              },
            },
          },
        });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/apps/weather/skills/rain_radar") {
        writeJson(response, {
          id: "rain_radar",
          name: "Rain radar",
          description: "Get nearby German rain radar.",
          providers: [{ provider: "dwd", name: "Deutscher Wetterdienst (DWD)" }],
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/apps/weather/skills/rain_radar") {
        const body = await readJsonBody(request);
        requests.push(body);
        if (body.location !== "Berlin") {
          response.writeHead(422, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ detail: "location missing" }));
          return;
        }
        writeJson(response, {
          success: true,
          data: {
            type: "rain_radar",
            provider: "Deutscher Wetterdienst (DWD) via Bright Sky",
            location: { name: "Berlin", country_code: "DE" },
            coverage: { status: "available", radius_km: body.radius_km ?? 5 },
            summary: { in_10_min: "No rain visible near Berlin." },
            timeline: [],
            rendering: { mode: "external_radar_blob", frame_count: 0 },
          },
          credits_charged: 1,
        });
        return;
      }
      response.writeHead(404);
      response.end();
    } catch (error) {
      response.writeHead(500, { "Content-Type": "text/plain" });
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await run({ apiUrl: `http://127.0.0.1:${address.port}`, requests });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

describe("CLI update-required cutover", () => {
  it("prints concise update-required guidance, reports no success, and exits nonzero", async () => {
    await withUpdateRequiredMock(async ({ apiUrl, tempHome, frameTypes, requestPaths }) => {
      const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        execFile(
          "node",
          ["dist/cli.js", "chats", "new", "This must not reach inference", "--no-pii-detection"],
          {
            cwd: PACKAGE_ROOT,
            encoding: "utf-8",
            env: { ...process.env, TERM: "dumb", HOME: tempHome, USERPROFILE: tempHome, OPENMATES_API_URL: apiUrl },
            timeout: 25_000,
          },
          (error, stdout, stderr) => resolve({
            status: error ? ("code" in error && typeof error.code === "number" ? error.code : 1) : 0,
            stdout,
            stderr,
          }),
        );
      });

      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /OpenMates CLI update required\. Run `openmates upgrade` and retry\./);
      assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /success/i);
      assert.equal(requestPaths.includes("GET /v1/learning-mode"), false);
      // Legacy fallback reads once during CLI preparation and again at the fresh Personal Send boundary.
      assert.equal(requestPaths.filter((path) => path === "GET /v1/sdk/memories").length, 2);
      assert.equal(requestPaths.some((path) => path.includes("export-account-data")), false);
      assert.equal(frameTypes.includes("chat_turn_preflight"), true);
      assert.equal(frameTypes.includes("chat_message_added"), false);
    });
  });

  it("leaves read-only local example history available", () => {
    const result = runCliWithoutSessionResult(["chats", "show", "1", "--json"]);
    assert.equal(result.status, 0);
    const output = JSON.parse(result.stdout) as { messages?: unknown[] };
    assert.ok(Array.isArray(output.messages));
    assert.ok(output.messages.length > 0);
  });
});

describe("CLI goal chat", () => {
  it("shows goal-chat help for the singular chat command", () => {
    const output = runCli(["chat", "--help"]);
    assert.match(output, /Goal chat command:/);
    assert.match(output, /openmates chat --goal <goal>/);
  });

  it("rejects API-key goal chats with SDK guidance", () => {
    const result = runCliWithoutSessionResult(["chat", "--goal", "Ship docs", "--api-key", "sk-test"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /For API-key clients, use the npm or pip SDK chats\.send/);
  });

  it("starts a saved chat and attaches a draft plan", async () => {
    await withGoalChatMock(async ({ apiUrl, tempHome, frameTypes, requestPaths, chatMessages, planRequests }) => {
      const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        execFile(
          "node",
          ["dist/cli.js", "chat", "--goal", "Ship the docs update", "--title", "Docs launch", "--project", GOAL_CHAT_PROJECT_ID, "--json"],
          {
            cwd: PACKAGE_ROOT,
            encoding: "utf-8",
            env: { ...process.env, TERM: "dumb", HOME: tempHome, USERPROFILE: tempHome, OPENMATES_API_URL: apiUrl },
            timeout: 20_000,
          },
          (error, stdout, stderr) => resolve({
            status: error && "code" in error && typeof error.code === "number" ? error.code : 0,
            stdout,
            stderr,
          }),
        );
      });
      assert.equal(
        result.status,
        0,
        `stdout=${result.stdout}\nstderr=${result.stderr}\nrequests=${JSON.stringify(requestPaths)}\nframes=${JSON.stringify(frameTypes)}\nplans=${JSON.stringify(planRequests)}`,
      );
      assert.notEqual(
        result.stdout.trim(),
        "",
        `stdout=${result.stdout}\nstderr=${result.stderr}\nrequests=${JSON.stringify(requestPaths)}\nframes=${JSON.stringify(frameTypes)}\nplans=${JSON.stringify(planRequests)}`,
      );
      const output = result.stdout;
      const parsed = JSON.parse(output) as { chat_id?: string; plan?: { title?: string; goal?: string; status?: string; primary_chat_id?: string } };
      assert.match(parsed.chat_id ?? "", /^[0-9a-f-]{36}$/i);
      assert.equal(parsed.plan?.title, "Docs launch");
      assert.equal(parsed.plan?.goal, "Ship the docs update");
      assert.equal(parsed.plan?.status, "draft");
      assert.equal(parsed.plan?.primary_chat_id, parsed.chat_id);
      assert.deepEqual(chatMessages, ["Ship the docs update"]);
      assert.equal(frameTypes.includes("chat_turn_preflight"), true);
      assert.equal(frameTypes.includes("chat_message_added"), true);
      assert.equal(planRequests.length, 1);
      assert.equal(planRequests[0].primary_chat_id, parsed.chat_id);
      assert.deepEqual(planRequests[0].linked_project_ids, [GOAL_CHAT_PROJECT_ID]);
      assert.equal(planRequests[0].status, "draft");
      assert.equal(typeof planRequests[0].encrypted_goal, "string");
      assert.equal(JSON.stringify(planRequests[0]).includes("Ship the docs update"), false);
      const wrappers = planRequests[0].key_wrappers as Array<Record<string, unknown>>;
      assert.equal(wrappers.some((wrapper) => wrapper.key_type === "chat"), true);
    });
  });
});

describe("SDK entrypoint", () => {
  it("does not run CLI help when imported", () => {
    const output = execFileSync("node", ["--input-type=module", "-e", "import './dist/index.js';"], {
      cwd: PACKAGE_ROOT,
      encoding: "utf-8",
      env: { ...process.env, TERM: "dumb" },
      timeout: 15_000,
    });

    assert.equal(output, "");
  });
});

describe("assistant response feedback parity", () => {
  it("thanks only for 4-5 star ratings", () => {
    assert.deepEqual(buildAssistantFeedbackDecision(5), {
      rating: 5,
      action: "thanks",
      message: "Thanks for the feedback!",
    });
  });

  it("prompts report issue with the web prefill for 1-3 star ratings", () => {
    assert.deepEqual(buildAssistantFeedbackDecision(3), {
      rating: 3,
      action: "report_issue",
      message: "Thanks for the feedback!",
      reportTitle: "Assistant response quality bad:",
    });
  });

  it("exposes the decision through the CLI command", () => {
    const output = runCliWithoutSession([
      "feedback",
      "assistant-response",
      "--rating",
      "2",
      "--json",
    ]);
    const parsed = JSON.parse(output) as {
      rating: number;
      action: string;
      message: string;
      reportTitle: string;
    };

    assert.equal(parsed.rating, 2);
    assert.equal(parsed.action, "report_issue");
    assert.equal(parsed.message, "Thanks for the feedback!");
    assert.equal(parsed.reportTitle, "Assistant response quality bad:");
  });
});

// ---------------------------------------------------------------------------
// deriveAppUrl
// ---------------------------------------------------------------------------

describe("deriveAppUrl", () => {
  const original = process.env.OPENMATES_APP_URL;
  function reset() {
    if (original === undefined) {
      delete process.env.OPENMATES_APP_URL;
    } else {
      process.env.OPENMATES_APP_URL = original;
    }
  }

  it("maps production API to production web app", () => {
    reset();
    assert.strictEqual(
      deriveAppUrl("https://api.openmates.org"),
      "https://app.openmates.org",
    );
  });

  it("maps dev API to dev web app", () => {
    reset();
    assert.strictEqual(
      deriveAppUrl("https://api.dev.openmates.org"),
      "https://app.dev.openmates.org",
    );
  });

  it("maps localhost:8000 to localhost:5173", () => {
    reset();
    assert.strictEqual(
      deriveAppUrl("http://localhost:8000"),
      "http://localhost:5173",
    );
  });

  it("maps self-hosted api subdomains to matching app subdomains", () => {
    reset();
    assert.strictEqual(
      deriveAppUrl("https://api.custom-instance.example.com"),
      "https://app.custom-instance.example.com",
    );
  });

  it("uses the same origin for self-hosted API URLs without an api subdomain", () => {
    reset();
    assert.strictEqual(
      deriveAppUrl("https://openmates.example.com/api"),
      "https://openmates.example.com",
    );
  });

  it("respects OPENMATES_APP_URL env override", () => {
    process.env.OPENMATES_APP_URL = "https://my-custom-app.example.com";
    try {
      assert.strictEqual(
        deriveAppUrl("https://api.openmates.org"),
        "https://my-custom-app.example.com",
      );
    } finally {
      reset();
    }
  });

  it("strips trailing slash from OPENMATES_APP_URL override", () => {
    process.env.OPENMATES_APP_URL = "https://my-custom-app.example.com/";
    try {
      assert.strictEqual(
        deriveAppUrl("https://api.openmates.org"),
        "https://my-custom-app.example.com",
      );
    } finally {
      reset();
    }
  });
});

describe("defaultCloneBranchForVersion", () => {
  it("uses dev for prerelease CLI versions", () => {
    assert.strictEqual(defaultCloneBranchForVersion("0.13.0-alpha.12"), "dev");
    assert.strictEqual(defaultCloneBranchForVersion("0.13.0-beta.1"), "dev");
    assert.strictEqual(defaultCloneBranchForVersion("1.0.0-rc.1"), "dev");
  });

  it("uses the repository default branch for stable CLI versions", () => {
    assert.strictEqual(defaultCloneBranchForVersion("0.11.1"), null);
    assert.strictEqual(defaultCloneBranchForVersion("1.0.0"), null);
  });
});

describe("CLI server command startup feedback", () => {
  it("rejects an unsafe or corrupt restore archive before stopping services", () => {
    const root = mkdtempSync(join(tmpdir(), "openmates-cli-restore-preflight-"));
    const installPath = join(root, "install");
    const archiveDir = join(root, "archive");
    const fakeBin = join(root, "bin");
    const dockerLog = join(root, "docker.log");
    try {
      mkdirSync(installPath, { recursive: true });
      mkdirSync(join(installPath, "backend", "core"), { recursive: true });
      writeFileSync(join(installPath, "backend", "core", "docker-compose.yml"), "services: {}\n");
      mkdirSync(archiveDir);
      mkdirSync(fakeBin);
      writeFileSync(join(installPath, ".env"), "RUNTIME_MARKER=unchanged\n");
      const fakeDocker = join(fakeBin, "docker");
      writeFileSync(fakeDocker, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$DOCKER_CALL_LOG"\n[ "$1" = "version" ]\n');
      chmodSync(fakeDocker, 0o755);

      for (const [name, recoveryScope, validChecksum] of [
        ["unsafe-scope", "database-and-runtime-only", true],
        ["bad-checksum", "full-core", false],
      ] as const) {
        const manifest = `${JSON.stringify({ role: "core", backup_format_version: 2, recovery_scope: recoveryScope })}\n`;
        writeFileSync(join(archiveDir, "manifest.json"), manifest);
        const checksum = createHash("sha256").update(manifest).digest("hex");
        writeFileSync(join(archiveDir, "checksums.sha256"), `${validChecksum ? checksum : "0".repeat(64)}  manifest.json\n`);
        const archivePath = join(root, `${name}.tar.gz`);
        execFileSync("tar", ["-czf", archivePath, "-C", archiveDir, "."]);
        const result = spawnSync("node", ["dist/cli.js", "server", "restore", "--path", installPath, "--role", "core", "--file", archivePath, "--yes"], {
          cwd: PACKAGE_ROOT,
          encoding: "utf-8",
          env: { ...process.env, HOME: root, USERPROFILE: root, PATH: `${fakeBin}:${process.env.PATH ?? ""}`, DOCKER_CALL_LOG: dockerLog },
          timeout: 15_000,
        });
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, name === "unsafe-scope" ? /refusing unsafe full core restore/ : /Backup checksum mismatch/);
        assert.equal(readFileSync(dockerLog, "utf-8"), "version\n", `${name} must not call docker compose stop`);
        assert.equal(readFileSync(join(installPath, ".env"), "utf-8"), "RUNTIME_MARKER=unchanged\n");
        assert.equal(existsSync(join(installPath, "backups")), false);
        writeFileSync(dockerLog, "");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("prints immediate branded status for backup before Docker work", () => {
    const tempPath = join(tmpdir(), `openmates-cli-backup-feedback-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(tempPath, { recursive: true });
    try {
      const result = runCliWithoutSessionResult(["server", "backup", "--path", tempPath, "--role", "core"]);
      assert.match(result.stdout, /OPENMATES/);
      assert.match(result.stdout, /Running OpenMates server backup/);
      assert.match(result.stdout, new RegExp(`Path: ${tempPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.match(result.stdout, /Role: core/);
    } finally {
      rmSync(tempPath, { recursive: true, force: true });
    }
  });

  it("keeps backup list and JSON output machine-friendly", () => {
    const tempPath = join(tmpdir(), `openmates-cli-backup-list-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    mkdirSync(join(tempPath, "backend", "core"), { recursive: true });
    writeFileSync(join(tempPath, "backend", "core", "docker-compose.yml"), "services: {}\n");
    try {
      const listOutput = runCliWithoutSession(["server", "backup", "list", "--path", tempPath, "--role", "core"]);
      assert.doesNotMatch(listOutput, /OPENMATES/);
      assert.match(listOutput, /Backups for core:/);

      const listJson = runCliWithoutSession(["server", "backup", "list", "--path", tempPath, "--role", "core", "--json"]);
      assert.deepEqual(JSON.parse(listJson), { role: "core", backupDir: join(tempPath, "backups", "core"), files: [] });

      const jsonResult = runCliWithoutSessionResult(["server", "backup", "--path", join(tempPath, "missing"), "--role", "core", "--json"]);
      assert.doesNotMatch(jsonResult.stdout, /OPENMATES/);
      assert.doesNotMatch(jsonResult.stderr, /OPENMATES/);
    } finally {
      rmSync(tempPath, { recursive: true, force: true });
    }
  });
});

describe("CLI named authentication profiles", () => {
  it("renders a useful account summary without protocol fields", async () => {
    const { printWhoAmI } = await import("../dist/cli.js");
    const output: string[] = [];
    const originalWrite = process.stdout.write;
    process.stdout.write = ((chunk: unknown) => { output.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      await printWhoAmI({ username: "demo", credits: 12345, tfa_enabled: true,
        last_opened: "12345678-1234-1234-1234-123456789abc", encrypted_key: "PRIVATE_CIPHERTEXT",
        consent_mates_default_settings: true, is_admin: false }, {
        apiUrl: "https://api.dev.openmates.org",
        getActiveTeamId: () => null,
        searchChats: async () => [{ id: "12345678-1234-1234-1234-123456789abc", title: "Plan a weekend trip" }],
      } as never);
    } finally { process.stdout.write = originalWrite; }
    const text = output.join("");
    assert.match(text, /Connection/);
    assert.match(text, /12,345/);
    assert.match(text, /Plan a weekend trip/);
    assert.match(text, /chats send --chat 12345678-1234-1234-1234-123456789abc/);
    assert.doesNotMatch(text, /PRIVATE_CIPHERTEXT|consent_mates|encrypted_key|Admin.*false/);
  });
  // contract-test: tooling — profile-selection, trusted-profile-boundary
  it("keeps unavailable last chats actionable and skips lookup for new-chat routes", async () => {
    const { printWhoAmI } = await import("../dist/cli.js");
    for (const lastOpened of ["/chat/new", "12345678-1234-1234-1234-123456789abc"]) {
      const output: string[] = [];
      let lookups = 0;
      const originalWrite = process.stdout.write;
      process.stdout.write = ((chunk: unknown) => { output.push(String(chunk)); return true; }) as typeof process.stdout.write;
      try {
        await printWhoAmI({ username: "demo", credits: 0, last_opened: lastOpened }, {
          apiUrl: "https://api.dev.openmates.org", getActiveTeamId: () => null,
          searchChats: async () => { lookups++; return []; },
        } as never);
      } finally { process.stdout.write = originalWrite; }
      assert.equal(lookups, lastOpened === "/chat/new" ? 0 : 1);
      assert.match(output.join(""), /chats list/);
      assert.doesNotMatch(output.join(""), /chats send --chat|12345678/);
    }
  });
  it("uses the selected profile in its login recovery command", () => {
    const result = runCliWithoutSessionResult(["--profile", "regression-profile", "whoami"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /openmates --profile regression-profile login/);
  });
  it("rejects an unsafe profile instead of silently checking the default account", () => {
    const result = runCliWithoutSessionResult(["--profile", "../wrong", "whoami", "--json"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /profile.*lowercase/i);
  });
  it("does not let a flag override the trusted Codex profile", () => {
    assert.throws(() => assertTrustedAccountGuardEnvironment({ profile: "other" }, {
      OPENMATES_PROFILE: "codex-personal", OPENMATES_API_URL: "https://api.dev.openmates.org",
    }), /profile/i);
  });
});

describe("CLI self-update commands", () => {
  // contract-test: tooling — upgrade-channel, upgrade-no-downgrade
  for (const installSucceeds of [true, false]) {
    it(installSucceeds ? "installs the checked version despite a stale npm channel cache" : "rejects npm success when the installed version did not change", () => {
      const prefix = mkdtempSync(join(tmpdir(), "openmates-install-"));
      const installed = join(prefix, "lib", "node_modules", "openmates");
      const bin = join(prefix, "bin");
      try {
        mkdirSync(installed, { recursive: true });
        mkdirSync(bin);
        cpSync(join(PACKAGE_ROOT, "dist"), join(installed, "dist"), { recursive: true });
        cpSync(join(PACKAGE_ROOT, "package.json"), join(installed, "package.json"));
        symlinkSync(join(PACKAGE_ROOT, "node_modules"), join(installed, "node_modules"), "dir");
        writeFileSync(join(bin, "npm"), `#!/usr/bin/env node\nconst fs = require('node:fs');
const file = ${JSON.stringify(join(installed, "package.json"))};
const spec = process.argv.find(arg => arg.startsWith('openmates@'));
if (${installSucceeds} && spec === 'openmates@99.0.0-alpha.5') {
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8')); pkg.version = '99.0.0-alpha.5'; fs.writeFileSync(file, JSON.stringify(pkg));
}\n`);
        chmodSync(join(bin, "npm"), 0o755);
        const result = spawnSync("node", [join(installed, "dist", "cli.js"), "upgrade", "--channel", "dev", "--package-manager", "npm", "--json"], {
          encoding: "utf8", env: { ...process.env, HOME: prefix, PATH: `${bin}:${process.env.PATH}`, OPENMATES_CLI_LATEST_VERSION: "99.0.0-alpha.5" },
        });
        if (installSucceeds) {
          assert.equal(result.status, 0, result.stderr);
          assert.equal(JSON.parse(readFileSync(join(installed, "package.json"), "utf8")).version, "99.0.0-alpha.5");
          assert.ok(JSON.parse(result.stdout).run.includes("openmates@99.0.0-alpha.5"));
        } else {
          assert.notEqual(result.status, 0);
          assert.match(result.stderr + result.stdout, /installed version.*expected/i);
        }
      } finally { rmSync(prefix, { recursive: true, force: true }); }
    });
  }
  it("does not downgrade a newer installed CLI to an older registry release", () => {
    const result = JSON.parse(runCli(["upgrade", "--dry-run", "--json"], {
      OPENMATES_CLI_LATEST_VERSION: "0.1.0",
    }));
    assert.equal(result.update_available, false);
  });

  it("selects the dev release channel and reports it in a dry run", () => {
    const result = JSON.parse(runCli(["upgrade", "--channel", "dev", "--dry-run", "--json"], {
      OPENMATES_CLI_LATEST_VERSION: "99.0.0-alpha.1",
    }));
    assert.equal(result.channel, "dev");
    assert.equal(result.package, "openmates@alpha");
  });

  it("persists a channel across profiles but never from a dry run", () => {
    const home = mkdtempSync(join(tmpdir(), "openmates-channel-"));
    const env = { HOME: home, USERPROFILE: home, OPENMATES_CLI_LATEST_VERSION: CLI_PACKAGE_VERSION };
    try {
      runCli(["upgrade", "--channel", "dev", "--dry-run", "--json"], env);
      assert.equal(existsSync(join(home, ".openmates", "updates.json")), false);
      runCli(["upgrade", "--channel", "dev", "--json"], env);
      const result = JSON.parse(runCli(["upgrade", "--dry-run", "--json"], { ...env, OPENMATES_PROFILE: "another-profile" }));
      assert.equal(result.channel, "dev");
      assert.equal(result.package, "openmates@alpha");
      runCli(["upgrade", "--channel", "main", "--json"], env);
      assert.equal(JSON.parse(readFileSync(join(home, ".openmates", "updates.json"), "utf8")).channel, "stable");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("preserves the running npm installation prefix despite a different npm default", () => {
    const prefix = mkdtempSync(join(tmpdir(), "openmates-prefix-"));
    const installed = join(prefix, "lib", "node_modules", "openmates");
    try {
      mkdirSync(installed, { recursive: true });
      cpSync(join(PACKAGE_ROOT, "dist"), join(installed, "dist"), { recursive: true });
      cpSync(join(PACKAGE_ROOT, "package.json"), join(installed, "package.json"));
      symlinkSync(join(PACKAGE_ROOT, "node_modules"), join(installed, "node_modules"), "dir");
      const result = JSON.parse(execFileSync("node", [join(installed, "dist", "cli.js"), "upgrade", "--package-manager", "npm", "--dry-run", "--json"], {
        encoding: "utf8",
        env: { ...process.env, npm_config_prefix: "/usr", OPENMATES_CLI_LATEST_VERSION: "99.0.0" },
      }));
      assert.deepEqual(result.run.slice(-2), ["--prefix", prefix]);
    } finally { rmSync(prefix, { recursive: true, force: true }); }
  });

  it("requires explicit downgrade consent and treats prereleases as older than stable", () => {
    const older = JSON.parse(runCli(["upgrade", "--version", "0.1.0", "--allow-downgrade", "--dry-run", "--json"], {
      OPENMATES_CLI_LATEST_VERSION: "0.1.0",
    }));
    assert.equal(older.update_available, true);
    const pre = JSON.parse(runCli(["upgrade", "--channel", "dev", "--dry-run", "--json"], {
      OPENMATES_CLI_LATEST_VERSION: CLI_PACKAGE_VERSION + "-alpha.10",
    }));
    assert.equal(pre.update_available, false);
  });

  it("lists update and upgrade aliases in global help", () => {
    const output = runCli(["help"]);
    assert.ok(output.startsWith(`OpenMates CLI ${CLI_PACKAGE_VERSION}\n`));
    assert.ok(output.includes(`Release branch: ${CLI_PACKAGE_VERSION.includes("-") ? "dev" : "main"}`));
    assert.match(output, /--version, -v, -version/);
    assert.match(output, /openmates version\s+Show CLI version and update availability/);
    assert.match(output, /openmates update\s+Update the installed OpenMates CLI package/);
    assert.match(output, /openmates upgrade\s+Alias for openmates update/);
  });

  it("prints branded npm update status in dry-run mode", () => {
    const output = runCli(["update", "--channel", "stable", "--dry-run"], {
      npm_config_user_agent: "",
      OPENMATES_CLI_LATEST_VERSION: "99.0.0",
    });
    assert.match(output, /OPENMATES/);
    assert.doesNotMatch(output, /OPENMATS\b/);
    assert.match(output, /Checking for updates/);
    assert.match(output, /Current version: \S+/);
    assert.match(output, /Latest version:\s+99\.0\.0/);
    assert.match(output, /Would run: npm install -g openmates@latest/);
  });

  it("skips self-update when the installed version already matches the latest version", () => {
    const output = runCli(["update", "--dry-run"], {
      npm_config_user_agent: "",
      OPENMATES_CLI_LATEST_VERSION: CLI_PACKAGE_VERSION,
    });
    assert.match(output, /OpenMates CLI is already up to date\./);
    assert.doesNotMatch(output, /Would run:/);
  });

  it("supports upgrade as the same dry-run command with a selected package manager", () => {
    const output = runCli(["upgrade", "--version", CLI_PACKAGE_VERSION, "--package-manager", "pnpm", "--dry-run", "--json"], {
      OPENMATES_CLI_LATEST_VERSION: CLI_PACKAGE_VERSION,
    });
    const parsed = JSON.parse(output) as {
      command: string;
      package_manager: string;
      package: string;
      run: string[];
      dry_run: boolean;
      latest_version: string;
      update_available: boolean;
    };
    assert.equal(parsed.command, "upgrade");
    assert.equal(parsed.package_manager, "pnpm");
    assert.equal(parsed.package, `openmates@${CLI_PACKAGE_VERSION}`);
    assert.deepEqual(parsed.run, ["pnpm", "add", "-g", `openmates@${CLI_PACKAGE_VERSION}`]);
    assert.equal(parsed.dry_run, true);
    assert.equal(parsed.latest_version, CLI_PACKAGE_VERSION);
    assert.equal(parsed.update_available, false);
  });

  it("prints version and update guidance through command and top-level flag", () => {
    const commandOutput = runCli(["version"], { OPENMATES_CLI_LATEST_VERSION: "99.0.0" });
    assert.match(commandOutput, new RegExp(`OpenMates CLI ${CLI_PACKAGE_VERSION.replace(/\./g, "\\.")}`));
    assert.match(commandOutput, /Update available: 99\.0\.0/);
    assert.match(commandOutput, /Run: openmates upgrade/);

    for (const flag of ["--version", "-v", "-version"]) {
      const flagOutput = runCli([flag], { OPENMATES_CLI_LATEST_VERSION: CLI_PACKAGE_VERSION });
      assert.match(flagOutput, new RegExp(`OpenMates CLI ${CLI_PACKAGE_VERSION.replace(/\./g, "\\.")}`));
      assert.match(flagOutput, /OpenMates CLI is up to date\./);
    }
  });
});

describe("CLI support command", () => {
  it("lists the top-level support command in global help", () => {
    const output = runCli(["help"]);
    assert.match(output, /openmates support\s+Show voluntary financial support options/);
  });

  it("prints voluntary financial support details without requiring login", () => {
    const output = runCliWithoutSession(["support"]);
    assert.match(output, /Support OpenMates development/);
    assert.match(output, /Financial support is voluntary/);
    assert.match(output, /https:\/\/app\.openmates\.org\/#settings\/support/);
    assert.doesNotMatch(output, /donate/i);
  });

  it("prints support details as JSON", () => {
    const output = runCliWithoutSession(["support", "--json"]);
    const parsed = JSON.parse(output) as { url: string; voluntary: boolean; message: string };

    assert.equal(parsed.url, "https://app.openmates.org/#settings/support");
    assert.equal(parsed.voluntary, true);
    assert.match(parsed.message, /Financial support is voluntary/);
  });
});

describe("apps code run command variants", () => {
  it("runs inline code through the canonical app-skill endpoint", async () => {
    await withCodeRunMockApi(async ({ apiUrl, requests, getHeaders }) => {
      const output = await runCliAsync([
        "apps", "code", "run",
        "--api-url", apiUrl,
        "--api-key", "test-key",
        "--json",
        "--language", "python",
        "--source-filename", "hello.py",
        "--code", "print('hello')\n",
        "--no-internet",
      ]);
      const result = JSON.parse(output) as { execution_id: string; final: { status: string } };
      docAssert("cli-apps-code-run-uses-app-skill-endpoint", () => {
        assert.equal(result.execution_id, "exec-1");
        assert.equal(result.final.status, "finished");
        assert.equal(getHeaders().authorization, "Bearer test-key");
      });
      const body = requests[0] as { requests: Array<{ entry_path: string; enable_internet: boolean; files: Array<{ path: string; language: string; is_target: boolean }> }> };
      assert.equal(body.requests[0].entry_path, "hello.py");
      assert.equal(body.requests[0].enable_internet, false);
      assert.deepEqual(body.requests[0].files.map((file) => [file.path, file.language, file.is_target]), [["hello.py", "python", true]]);
    });
  });

  // contract-test: direct surface=cli assertions=code-run.output.direct-transient,code-run.surface-parity
  it("prints direct-run output and artifact download metadata in human mode", async () => {
    await withCodeRunMockApi(async ({ apiUrl }) => {
      const output = await runCliAsync([
        "apps", "code", "run",
        "--api-url", apiUrl,
        "--api-key", "test-key",
        "--no-download",
        "--language", "python",
        "--source-filename", "hello.py",
        "--code", "print('hello')\n",
      ]);

      assert.match(output, /^ok\n/m);
      assert.match(output, /Artifacts:/);
      assert.match(output, /outputs\/summary\.csv \(text\/csv, 12 bytes; signed download available via --json\)/);
      assert.doesNotMatch(output, /https:\/\/example\.test\/download\/summary\.csv/);
      assert.match(output, /Skipped artifacts:/);
      assert.match(output, /outputs\/\.env \(hidden_path\)/);
    });
  });

  // contract-test: direct surface=cli assertions=code-run.execution.stream-status-visible,code-run.surface-parity
  it("returns a failing process status when the sandbox execution fails", async () => {
    await withCodeRunMockApi(async ({ apiUrl }) => {
      await assert.rejects(
        runCliAsync([
          "apps", "code", "run",
          "--api-url", apiUrl,
          "--api-key", "test-key",
          "--language", "python",
          "--source-filename", "failure.py",
          "--code", "raise RuntimeError('expected')\n",
        ]),
        /Code Run failed with exit code 1/,
      );
    }, { status: "failed", exit_code: 1, output: "expected failure\n" });
  });

  it("runs repeated --file inputs with an explicit entry", async () => {
    const dir = join(tmpdir(), `openmates-cli-file-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const appFile = join(dir, "app.py");
      const requirementsFile = join(dir, "requirements.txt");
      writeFileSync(appFile, "print('file')\n");
      writeFileSync(requirementsFile, "requests==2.32.3\n");
      await withCodeRunMockApi(async ({ apiUrl, requests }) => {
        await runCliAsync([
          "apps", "code", "run",
          "--api-url", apiUrl,
          "--api-key", "test-key",
          "--json",
          "--entry", "app.py",
          "--file", appFile,
          "--file", requirementsFile,
        ]);
        const body = requests[0] as { requests: Array<{ entry_path: string; files: Array<{ path: string; is_target: boolean }> }> };
        assert.equal(body.requests[0].entry_path, "app.py");
        assert.deepEqual(body.requests[0].files.map((file) => file.path).sort(), ["app.py", "requirements.txt"]);
        assert.equal(body.requests[0].files.find((file) => file.path === "app.py")?.is_target, true);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs --dir inputs with excludes", async () => {
    const dir = join(tmpdir(), `openmates-cli-dir-${Date.now()}`);
    mkdirSync(join(dir, "src"), { recursive: true });
    try {
      writeFileSync(join(dir, "main.py"), "print('dir')\n");
      writeFileSync(join(dir, "src", "helper.py"), "VALUE = 1\n");
      writeFileSync(join(dir, "debug.log"), "ignored\n");
      await withCodeRunMockApi(async ({ apiUrl, requests }) => {
        await runCliAsync([
          "apps", "code", "run",
          "--api-url", apiUrl,
          "--api-key", "test-key",
          "--json",
          "--entry", "main.py",
          "--dir", dir,
          "--exclude", "*.log",
        ]);
        const body = requests[0] as { requests: Array<{ files: Array<{ path: string }> }> };
        assert.deepEqual(body.requests[0].files.map((file) => file.path).sort(), ["main.py", "src/helper.py"]);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs raw --url inputs after client-side download", async () => {
    await withCodeRunMockApi(async ({ apiUrl, requests }) => {
      await runCliAsync([
        "apps", "code", "run",
        "--api-url", apiUrl,
        "--api-key", "test-key",
        "--json",
        "--entry", "main.py",
        "--url", `${apiUrl}/raw/main.py`,
      ]);
      const body = requests[0] as { requests: Array<{ files: Array<{ path: string; content_base64: string }> }> };
      assert.equal(body.requests[0].files[0].path, "main.py");
      assert.equal(Buffer.from(body.requests[0].files[0].content_base64, "base64").toString("utf8"), "print('url')\n");
    });
  });

  it("runs chat-bound mode without uploading direct files", async () => {
    await withCodeRunMockApi(async ({ apiUrl, requests }) => {
      await runCliAsync([
        "apps", "code", "run",
        "--api-url", apiUrl,
        "--api-key", "test-key",
        "--json",
        "--chat", "chat-1",
        "--target-embed", "embed-1",
      ]);
      const body = requests[0] as { requests: Array<{ mode: string; chat_id: string; target_embed_id: string; files: unknown[] }> };
      assert.equal(body.requests[0].mode, "chat_bound");
      assert.equal(body.requests[0].chat_id, "chat-1");
      assert.equal(body.requests[0].target_embed_id, "embed-1");
      assert.deepEqual(body.requests[0].files, []);
    });
  });

  // contract-test: supporting surface=cli assertions=cli.generated-files.safe-visible,code-run.execution.stream-status-visible
  it("retrieves Code Run completion through polling when streaming is unavailable", async () => {
    await withCodeRunStreamingMockApi(async ({apiUrl, tempHome, getStats}) => {
      const output = await runCliAsync(["apps", "code", "run", "--api-url", apiUrl,
        "--language", "python", "--code", "print('hello')", "--json"], {HOME: tempHome});
      assert.equal(JSON.parse(output).final.status, "finished");
      assert.deepEqual(getStats(), {rejected: 1, accepted: 0});
    }, true);
  });

  it("streams Code Run with a WebSocket token while keeping the refresh token out of the URL", async () => {
    await withCodeRunStreamingMockApi(async ({ apiUrl, tempHome, getStats }) => {
      const output = await runCliAsync([
        "apps", "code", "run",
        "--api-url", apiUrl,
        "--language", "python",
        "--source-filename", "hello.py",
        "--code", "print('hello')\n",
      ], { HOME: tempHome });
      assert.match(output, /STREAM_FALLBACK_OK/);
      assert.deepEqual(getStats(), { rejected: 0, accepted: 1 });
    });
  });
});

describe("apps travel search_connections typed request", () => {
  // contract-test: supporting surface=cli assertions=travel-search.realtime.source-faithful,travel-search.surface-parity
  it("maps pass-aware train flags into the app-skill request", () => {
    const request = buildTravelConnectionsRequest([], {
      origin: "Potsdam Hbf",
      destination: "Munich Hbf",
      date: "2026-06-01",
      transport: "train",
      providers: "example_rail,ExampleTransit",
      "owned-passes": "deutschland_ticket",
      "pass-only": true,
      "rail-products": "regional,s_bahn",
      "min-transfer-minutes": "15",
      "min-departure-time": "16:20",
      "max-departure-time": "16:45",
      "max-results": "8",
    });

    assert.deepEqual(request, {
      legs: [{ origin: "Potsdam Hbf", destination: "Munich Hbf", date: "2026-06-01" }],
      transport_methods: ["train"],
      providers: ["example_rail", "ExampleTransit"],
      owned_passes: ["deutschland_ticket"],
      rail_products: ["regional", "s_bahn"],
      pass_only: true,
      min_transfer_minutes: 15,
      min_departure_time: "16:20",
      max_departure_time: "16:45",
      max_results: 8,
    });
  });
});

describe("embed version commands", () => {
  const embedId = "12345678-1234-1234-1234-123456789abc";

  it("lists embed versions without encrypted blobs", async () => {
    await withEmbedVersionsMockApi(async ({ apiUrl, requests }) => {
      const output = await runCliAsync(["embeds", "versions", "list", embedId], { OPENMATES_API_URL: apiUrl });
      assert.match(output, /Embed versions/);
      assert.match(output, /v1/);
      assert.match(output, /v3 \(current\)/);
      assert.doesNotMatch(output, /encrypted_/);
      assert.deepEqual(requests, [`GET /v1/embeds/${embedId}/versions`]);
    });
  });

  it("shows a reconstructed historical version", async () => {
    await withEmbedVersionsMockApi(async ({ apiUrl, requests }) => {
      const output = await runCliAsync(["embeds", "versions", "show", embedId, "--version", "1"], { OPENMATES_API_URL: apiUrl });
      assert.match(output, /def calculate_average/);
      assert.deepEqual(requests, [`GET /v1/embeds/${embedId}/versions/1?capability=bounded-v1`]);
    });
  });

  it("writes a reconstructed historical version to a file", async () => {
    const tempFile = join(tmpdir(), `openmates-embed-version-${Date.now()}.py`);
    await withEmbedVersionsMockApi(async ({ apiUrl, requests }) => {
      const output = await runCliAsync(["embeds", "versions", "show", embedId, "--version", "1", "--output", tempFile], { OPENMATES_API_URL: apiUrl });
      assert.match(output, /Wrote .* v1/);
      assert.match(readFileSync(tempFile, "utf-8"), /def calculate_average/);
      assert.deepEqual(requests, [`GET /v1/embeds/${embedId}/versions/1?capability=bounded-v1`]);
    });
    rmSync(tempFile, { force: true });
  });

  it("requires local encrypted cache for client-side restore before any server restore endpoint", async () => {
    await withEmbedVersionsMockApi(async ({ apiUrl, requests }) => {
      const { stderr } = await runCliWithEmptyCacheSession(apiUrl, ["embeds", "versions", "restore", embedId, "--version", "1", "--yes"]);
      assert.match(stderr, /not found in local cache/);
      assert.deepEqual(requests.filter((request) => request !== "POST /v1/auth/session"), []);
    });
  });

  it("does not attempt plaintext server restore for any version", async () => {
    await withEmbedVersionsMockApi(async ({ apiUrl, requests }) => {
      const { stderr } = await runCliWithEmptyCacheSession(apiUrl, ["embeds", "versions", "restore", embedId, "--version", "2", "--yes"]);
      assert.match(stderr, /not found in local cache/);
      assert.deepEqual(requests.filter((request) => request !== "POST /v1/auth/session"), []);
    });
  });
});

describe("apps metadata commands", () => {
  it("runs generated app-skill commands with explicit schema-backed input", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, env }) => {
      const { stdout, stderr } = await execFileAsync("node", [
        "dist/cli.js",
        "--api-url", apiUrl,
        "apps", "code", "search_repos",
        "--input", JSON.stringify({ requests: [{ query: "typescript authentication library", language: "TypeScript" }] }),
      ], {
        cwd: PACKAGE_ROOT,
        encoding: "utf-8",
        env: { ...process.env, TERM: "dumb", ...env },
        timeout: 15_000,
      });

      assert.match(stdout, /example\/auth-library/);
      assert.equal(stderr, "");
      assert.deepEqual(requests[0], {
        url: "/v1/apps/code/skills/search_repos",
        body: { requests: [{ query: "typescript authentication library", language: "TypeScript" }] },
      });
    });
  });

  // contract-test: direct surface=cli assertions=home-search.filters.explicit-and-unknown,app-skills.history.renderable
  it("forwards home amenity rent and water constraints through generated typed flags", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      await runCliAsync([
        "--api-url", apiUrl, "apps", "home", "search", "Berlin",
        "--required-amenities", "balcony,elevator",
        "--excluded-amenities", "furnished",
        "--preferred-amenities", "garden,terrace",
        "--max-warm-rent-eur", "1500", "--max-cold-rent-eur", "1200",
        "--available-by", "2026-12-01", "--include-unconfirmed", "true",
        "--visual-analysis", "false", "--neighborhood-categories", "water,park,transit",
        "--neighborhood-radius-m", "2000", "--max-water-distance-m", "500",
        "--max-water-walk-minutes", "10", "--max-results", "3", "--json",
      ]);
      assert.deepEqual(requests, [{
        url: "/v1/apps/home/skills/search",
        body: { requests: [{
          query: "Berlin", required_amenities: ["balcony", "elevator"],
          excluded_amenities: ["furnished"], preferred_amenities: ["garden", "terrace"],
          max_warm_rent_eur: 1500, max_cold_rent_eur: 1200, available_by: "2026-12-01",
          include_unconfirmed: true, visual_analysis: false,
          neighborhood_categories: ["water", "park", "transit"], neighborhood_radius_m: 2000,
          max_water_distance_m: 500, max_water_walk_minutes: 10, max_results: 3,
        }] },
      }]);
    });
  });

  // contract-test: direct surface=cli assertions=app-skills.surface.semantic-parity,app-skills.search-relevance.optional-and-inferred
  it("forwards relevance criteria through generated typed app-skill flags", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      await runCliAsync([
        "--api-url", apiUrl,
        "apps", "fitness", "search_locations",
        "--query", "yoga",
        "--city", "Berlin",
        "--limit", "4",
        "--relevance-criteria", "beginner-friendly evening venues with explicit class variety",
        "--json",
      ]);

      assert.deepEqual(requests[0], {
        url: "/v1/apps/fitness/skills/search_locations",
        body: {
          requests: [{
            query: "yoga",
            city: "Berlin",
            limit: 4,
            relevance_criteria: "beginner-friendly evening venues with explicit class variety",
          }],
        },
      });
    });
  });

  // contract-test: supporting surface=cli assertions=app-skills.surface.semantic-parity,app-skills.history.renderable
  it("forwards shopping reference images through generated typed flags with category and price filters", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      const references = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "apps", "shopping", "search_products",
        "--query", "travel bag",
        "--category", "general_marketplace",
        "--country", "de",
        "--max-results", "3",
        "--min-price", "50.5",
        "--max-price", "150",
        "--reference-images", references.join(","),
        "--relevance-criteria", "compact olive bag matching the reference images for train travel",
        "--json",
      ]);

      assert.deepEqual(requests, [{
        url: "/v1/apps/shopping/skills/search_products",
        body: { requests: [{
          query: "travel bag",
          category: "general_marketplace",
          country: "de",
          max_results: 3,
          min_price: 50.5,
          max_price: 150,
          reference_images: references,
          relevance_criteria: "compact olive bag matching the reference images for train travel",
        }] },
      }]);
      const product = JSON.parse(output).data.results[0].results[0];
      assert.equal(product.price_cents, 12890);
      assert.equal(product.currency, "EUR");
      assert.equal(product.provider, "ExampleRetail");
    });
  });

  // contract-test: direct surface=cli assertions=app-skills.surface.semantic-parity,app-skills.search-relevance.optional-and-inferred
  it("forwards repository relevance criteria through generated typed input", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      await runCliAsync([
        "--api-url", apiUrl,
        "apps", "code", "search_repos",
        "--query", "typescript authentication library",
        "--count", "4",
        "--relevance-criteria", "permissive license and explicit recent repository activity",
        "--json",
      ]);

      assert.deepEqual(requests[0], {
        url: "/v1/apps/code/skills/search_repos",
        body: {
          requests: [{
            query: "typescript authentication library",
            count: 4,
            relevance_criteria: "permissive license and explicit recent repository activity",
          }],
        },
      });
    });
  });

  it("keeps explicit app-skill metadata inspection available", async () => {
    await withFlatWeatherSkillMockApi(async ({ apiUrl }) => {
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "apps", "skill-info", "weather", "rain_radar",
      ]);

      assert.match(output, /rain_radar/);
      assert.match(output, /Optional parameters/);
      assert.match(output, /Input example/);
      assert.doesNotMatch(output, /openmates apps weather rain_radar --input/);
    });
  });

  // contract-test: supporting surface=cli assertions=cli.apps.skill-info-chat-only
  it("describes chat-only skills from app metadata instead of failing with 404/405", async () => {
    const server = createServer((request, response) => {
      if (request.method === "GET" && request.url?.startsWith("/v1/apps/design/metadata")) {
        writeJson(response, {
          id: "design",
          name: "Design",
          skills: [{ id: "embroidery", name: "Embroidery", description: "Turn a vector graphic into machine files.", providers: [{ name: "E2B" }] }],
        });
        return;
      }
      if (request.method === "GET" && request.url === "/openapi.json") {
        writeJson(response, { paths: {} });
        return;
      }
      response.writeHead(request.url === "/v1/apps/design/skills/search_icons" ? 405 : 404);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const apiUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    try {
      const output = await runCliAsync(["--api-url", apiUrl, "apps", "skill-info", "design", "embroidery"]);
      assert.match(output, /Embroidery/);
      assert.match(output, /openmates apps design embroidery --file <graphic\.svg> --width <mm>/);
      assert.doesNotMatch(output, /undefined/);
      const json = JSON.parse(await runCliAsync(["--api-url", apiUrl, "apps", "skill-info", "design", "embroidery", "--json"]));
      assert.equal(json.id, "embroidery");
      assert.equal(json.rest_api, false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("lists public example chats linked to an app skill as JSON", () => {
    const output = runCliWithoutSession([
      "apps", "examples", "web", "search", "--json",
    ]);
    const parsed = JSON.parse(output) as {
      app_id?: string;
      skill_id?: string;
      examples?: Array<{ chat_id?: string; slug?: string; linked_app_skills?: string[]; commands?: Record<string, string> }>;
    };

    assert.equal(parsed.app_id, "web");
    assert.equal(parsed.skill_id, "search");
    assert.ok(parsed.examples?.some((example) => example.chat_id === "example-gigantic-airplanes"));
    assert.equal(parsed.examples?.some((example) => example.chat_id === "example-flights-berlin-bangkok"), false);
    assert.ok(parsed.examples?.every((example) => example.linked_app_skills?.includes("web.search")));
    assert.equal(
      parsed.examples?.find((example) => example.chat_id === "example-gigantic-airplanes")?.commands?.show,
      "openmates chats show example-gigantic-airplanes",
    );
  });

  it("renders public example chats linked to an app skill in human output", () => {
    const output = runCliWithoutSession(["apps", "examples", "web", "search"]);
    assert.match(output, /Example chats for web\/search/);
    assert.match(output, /example-gigantic-airplanes/);
    assert.match(output, /Show: openmates chats show example-gigantic-airplanes/);
    assert.match(output, /Open: openmates chats open gigantic-airplanes-transporting-rocket-parts/);
  });

  it("does not discover unpublished provider examples through app skills", () => {
    for (const [app, skill] of [["shopping", "search_products"], ["travel", "search_connections"], ["hosting", "search_domains"], ["jobs", "search"]]) {
      const parsed = JSON.parse(runCliWithoutSession(["apps", "examples", app, skill, "--json"]));
      assert.deepEqual(parsed.examples, []);
    }
  });

  it("does not advertise retired rain-radar examples in skill-info output", async () => {
    await withFlatWeatherSkillMockApi(async ({ apiUrl }) => {
      const output = await runCliAsync([
        "--api-url", apiUrl, "apps", "skill-info", "weather", "rain_radar",
      ]);
      assert.doesNotMatch(output, /example-rostock-heavy-rain-radar/);
    });
  });

  it("starts a chat asking for 3D models through the CLI chat command", async () => {
    await withAnonymousMockApi(async ({ apiUrl, requests, tempHome }) => {
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "chats", "new",
        "Find 3D printable benchy models",
        "--json",
      ], { HOME: tempHome });
      const parsed = JSON.parse(output) as { assistant?: string };

      assert.equal(parsed.assistant, "anonymous inference ok");
      assert.equal(requests.length, 1);
      assert.match(JSON.stringify(requests[0]), /Find 3D printable benchy models/);
    });
  });

  it("runs the explicit models3d search command", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "apps", "models3d", "search",
        "--query", "benchy",
        "--count", "2",
        "--providers", "ExampleModels",
        "--sort", "newest",
        "--free-only",
        "--relevance-criteria", "compact models with explicit print and license evidence",
        "--disable-prompt-injection-protection",
        "--json",
      ]);
      const parsed = JSON.parse(output) as { data?: { results?: Array<Record<string, unknown>> } };

      assert.equal(requests.length, 1);
      assert.deepEqual(requests[0], {
        url: "/v1/apps/models3d/skills/search",
        body: {
          requests: [{
            query: "benchy",
            count: 2,
            providers: ["ExampleModels"],
            sort: "newest",
            free_only: true,
            relevance_criteria: "compact models with explicit print and license evidence",
          }],
          security: { prompt_injection_protection: "disabled" },
        },
      });
      assert.equal(parsed.data?.results?.[0]?.result_count, 1);
      assert.doesNotMatch(output, /open_cta_label/);
      assert.match(output, /Creative Tools/);
    });
  });

  // contract-test: direct surface=cli assertions=app-skills.surface.semantic-parity,app-skills.search-relevance.optional-and-inferred
  it("forwards models3d relevance criteria through generated JSON input", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      const input = {
        requests: [{
          query: "phone stand",
          count: 3,
          relevance_criteria: "foldable adjustable travel stand with explicit feature evidence",
        }],
      };
      await runCliAsync([
        "--api-url", apiUrl,
        "apps", "models3d", "search",
        "--input", JSON.stringify(input),
        "--json",
      ]);

      assert.deepEqual(requests[0], {
        url: "/v1/apps/models3d/skills/search",
        body: input,
      });
    });
  });

  it("runs code image_to_html from a local image file and resolves the task", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      const tempDir = mkdtempSync(join(tmpdir(), "openmates-cli-image-to-html-"));
      const file = join(tempDir, "mockup.png");
      writeFileSync(file, Buffer.from("iVBORw0KGgo=", "base64"));
      try {
        const output = await runCliAsync([
          "--api-url", apiUrl,
          "apps", "code", "image_to_html",
          "--file", file,
          "--max-correction-passes", "0",
          "--json",
        ]);
        const parsed = JSON.parse(output) as { data?: { html?: string; usage?: { credits_charged?: number } } };

        assert.equal(requests[0].url, "/v1/apps/code/skills/image_to_html");
        assert.deepEqual(requests[0].body, {
          requests: [{
            image_base64: "iVBORw0KGgo=",
            mime_type: "image/png",
            filename: "mockup.png",
            max_correction_passes: 0,
          }],
        });
        assert.match(parsed.data?.html ?? "", /Generated/);
        assert.equal(parsed.data?.usage?.credits_charged, 30);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });

  it("runs the explicit design search-icons command", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "apps", "design", "search_icons",
        "--query", "home",
        "--count", "12",
        "--license-policy", "permissive",
        "--json",
      ]);
      const parsed = JSON.parse(output) as { data?: { result_count?: number } };

      assert.equal(requests.length, 1);
      assert.deepEqual(requests[0], {
        url: "/v1/apps/design/skills/search_icons",
        body: {
          requests: [{
            query: "home",
            count: 12,
            license_policy: "permissive",
          }],
        },
      });
      assert.equal(parsed.data?.result_count, 1);
      assert.doesNotMatch(output, /svg_markup|preview_server_url|api\.iconify\.design/);
      assert.match(output, /lucide:home/);
    });
  });

  it("exports a design icon as a recolored SVG", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      const tempDir = mkdtempSync(join(tmpdir(), "openmates-cli-icon-export-"));
      const outputPath = join(tempDir, "home.svg");
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "apps", "design", "export-icon",
        "lucide:home",
        "--color", "#111827",
        "--output", outputPath,
        "--json",
      ]);
      const parsed = JSON.parse(output) as { success?: boolean; format?: string; bytes?: number; svg_path?: string };

      assert.deepEqual(requests.at(-1), {
        url: "/v1/apps/design/icons/iconify/lucide/home.svg",
        body: null,
      });
      assert.equal(parsed.success, true);
      assert.equal(parsed.format, "svg");
      assert.equal(parsed.svg_path, "/v1/apps/design/icons/iconify/lucide/home.svg");
      assert.ok((parsed.bytes ?? 0) > 0);
      assert.match(readFileSync(outputPath, "utf-8"), /#111827/);
    });
  });

  it("routes nested app-skill errors through explicit command result formatting", async () => {
    await withSkillFormattingMockApi(async ({ apiUrl, requests, runCli: runCliAsync }) => {
      let stdout = "";
      let stderr = "";
      try {
        await runCliAsync([
          "--api-url", apiUrl,
          "apps", "workflows", "search",
          "--input", JSON.stringify({ query: "vault-blocked" }),
        ]);
        assert.fail("expected workflows search to fail when Vault key material is missing");
      } catch (error) {
        stdout = (error as { stdout?: string }).stdout ?? "";
        stderr = (error as { stderr?: string }).stderr ?? String(error);
      }

      assert.equal(stdout, "");
      assert.match(stderr, /Workflow encryption requires the user's Vault key id/);
      assert.doesNotMatch(stderr, /No results found/i);
      assert.deepEqual(requests[0], {
        url: "/v1/apps/workflows/skills/search",
        body: { query: "vault-blocked" },
      });
    });
  });
});

describe("chat deletion command", () => {
  it("skips chat title resolution when --yes is provided", async () => {
    const chatId = "11111111-2222-4333-8444-555555555555";

    await withChatDeleteMock(async ({ apiUrl, tempHome, frameTypes, requestPaths }) => {
      const result = await execFileAsync("node", ["dist/cli.js", "chats", "delete", chatId, "--yes"], {
        cwd: PACKAGE_ROOT,
        encoding: "utf-8",
        env: { ...process.env, TERM: "dumb", HOME: tempHome, USERPROFILE: tempHome, OPENMATES_API_URL: apiUrl },
        timeout: 15_000,
      });

      assert.match(result.stdout, /1\/1 chat\(s\) deleted\./);
      assert.deepEqual(frameTypes, ["native_client_lifecycle", "delete_chat", "native_client_lifecycle"]);
      assert.equal(requestPaths.some((path) => path.includes("/v1/chats")), false);
    });
  });
});

// ---------------------------------------------------------------------------
// Follow-up suggestions rendering helpers (network-free)
// ---------------------------------------------------------------------------

/**
 * Simulate the terminal output format for follow-up suggestions.
 * Mirrors the rendering logic in sendMessageStreaming() and printChatConversation()
 * in cli.ts without requiring a live network connection.
 */
function renderFollowUpSuggestions(
  shortChatId: string,
  suggestions: string[],
): string {
  if (suggestions.length === 0) return "";
  let out = "Suggested follow-ups:\n";
  for (const suggestion of suggestions) {
    const escaped = suggestion.replace(/"/g, '\\"');
    out += `  • ${suggestion}\n`;
    out += `    openmates chats send --chat ${shortChatId} "${escaped}"\n`;
  }
  return out;
}

describe("follow-up suggestions rendering", () => {
  it("renders a list of follow-up suggestions with send commands", () => {
    const output = renderFollowUpSuggestions("d262cb68", [
      "What are the main benefits?",
      "Can you give me an example?",
    ]);
    assert.ok(output.includes("Suggested follow-ups:"));
    assert.ok(output.includes("• What are the main benefits?"));
    assert.ok(
      output.includes(
        'openmates chats send --chat d262cb68 "What are the main benefits?"',
      ),
    );
    assert.ok(output.includes("• Can you give me an example?"));
    assert.ok(
      output.includes(
        'openmates chats send --chat d262cb68 "Can you give me an example?"',
      ),
    );
  });

  it("renders nothing for empty suggestions list", () => {
    const output = renderFollowUpSuggestions("d262cb68", []);
    assert.strictEqual(output, "");
  });

  it("escapes double quotes inside suggestion text for shell safety", () => {
    const output = renderFollowUpSuggestions("a1b2c3d4", [
      'What is "machine learning"?',
    ]);
    assert.ok(
      output.includes(
        `openmates chats send --chat a1b2c3d4 "What is \\"machine learning\\"?"`,
      ),
    );
  });
});

// ---------------------------------------------------------------------------
// New chat suggestions rendering helpers (network-free)
// ---------------------------------------------------------------------------

/**
 * Simulate new-chat suggestion rendering.
 * Mirrors printNewChatSuggestion() in cli.ts without network.
 */
function renderNewChatSuggestion(
  suggestion: { body: string },
  index: number,
): string {
  const escaped = suggestion.body.replace(/"/g, '\\"');
  return (
    `${index}. ${suggestion.body}\n` +
    `   openmates chats new "${escaped}"\n`
  );
}

describe("new chat suggestions rendering", () => {
  it("renders a plain suggestion without app or skill labels", () => {
    const output = renderNewChatSuggestion({ body: "Find upcoming drawing workshops in Berlin" }, 1);
    assert.ok(output.startsWith("1. Find upcoming drawing workshops"));
    assert.ok(
      output.includes(
        'openmates chats new "Find upcoming drawing workshops in Berlin"',
      ),
    );
  });

  it("renders legacy-prefixed suggestions as already-stripped plain text", () => {
    const output = renderNewChatSuggestion({ body: "Find current AI news" }, 2);
    assert.ok(output.startsWith("2. Find current AI news"));
    assert.ok(!output.includes("[web-search]"));
  });

  it("correctly numbers multiple suggestions", () => {
    const suggestions = [
      "Search current AI trends",
      "Find startup funding news",
      "Explain how to improve sleep",
    ];
    const outputs = suggestions.map((body, i) => renderNewChatSuggestion({ body }, i + 1));
    assert.ok(outputs[0].startsWith("1."));
    assert.ok(outputs[1].startsWith("2."));
    assert.ok(outputs[2].startsWith("3."));
  });

  it("escapes double quotes in suggestion body for shell safety", () => {
    const output = renderNewChatSuggestion({ body: 'Summarize the book "Thinking Fast and Slow"' }, 1);
    assert.ok(
      output.includes(
        'openmates chats new "Summarize the book \\"Thinking Fast and Slow\\""',
      ),
    );
  });
});

// ---------------------------------------------------------------------------
// --followup flag: suggestion resolution helpers (network-free)
// ---------------------------------------------------------------------------

/**
 * Simulate the --followup <n> resolution logic from the `chats send` handler.
 * Returns the selected suggestion text or an error string.
 * Mirrors the logic in handleChats() send branch in cli.ts.
 */
function resolveFollowUp(
  suggestions: string[],
  n: number,
): { ok: true; message: string } | { ok: false; error: string } {
  if (suggestions.length === 0) {
    return { ok: false, error: "no_suggestions" };
  }
  if (isNaN(n) || n < 1) {
    return { ok: false, error: "invalid_n" };
  }
  if (n > suggestions.length) {
    return {
      ok: false,
      error: `out_of_range:${suggestions.length}`,
    };
  }
  return { ok: true, message: suggestions[n - 1] };
}

describe("--followup flag resolution", () => {
  const SUGGESTIONS = [
    "What are the main trade-offs?",
    "Can you show a code example?",
    "How does this compare to alternatives?",
    "What are common pitfalls to avoid?",
    "Is there a simpler approach?",
    "What documentation should I read next?",
  ];

  it("resolves --followup 1 to the first suggestion", () => {
    const result = resolveFollowUp(SUGGESTIONS, 1);
    assert.ok(result.ok);
    assert.strictEqual(
      result.ok && result.message,
      "What are the main trade-offs?",
    );
  });

  it("resolves --followup 3 to the third suggestion", () => {
    const result = resolveFollowUp(SUGGESTIONS, 3);
    assert.ok(result.ok);
    assert.strictEqual(
      result.ok && result.message,
      "How does this compare to alternatives?",
    );
  });

  it("resolves --followup 6 to the last suggestion (boundary)", () => {
    const result = resolveFollowUp(SUGGESTIONS, 6);
    assert.ok(result.ok);
    assert.strictEqual(
      result.ok && result.message,
      "What documentation should I read next?",
    );
  });

  it("returns error when n is out of range (too high)", () => {
    const result = resolveFollowUp(SUGGESTIONS, 7);
    assert.ok(!result.ok);
    assert.ok(!result.ok && result.error.startsWith("out_of_range:"));
    // Error message includes the actual count for user feedback
    assert.ok(!result.ok && result.error.includes(String(SUGGESTIONS.length)));
  });

  it("returns error for n=0 (invalid — 1-based index)", () => {
    const result = resolveFollowUp(SUGGESTIONS, 0);
    assert.ok(!result.ok);
    assert.strictEqual(!result.ok && result.error, "invalid_n");
  });

  it("returns error for negative n", () => {
    const result = resolveFollowUp(SUGGESTIONS, -1);
    assert.ok(!result.ok);
    assert.strictEqual(!result.ok && result.error, "invalid_n");
  });

  it("returns error when suggestions list is empty", () => {
    const result = resolveFollowUp([], 1);
    assert.ok(!result.ok);
    assert.strictEqual(!result.ok && result.error, "no_suggestions");
  });

  it("resolves a suggestion with quotes correctly (shell safety check)", () => {
    const withQuotes = [
      'Explain "zero-knowledge proofs" in plain English',
      "What is a practical use case?",
    ];
    const result = resolveFollowUp(withQuotes, 1);
    assert.ok(result.ok);
    // The message contains quotes — callers must escape before embedding in shell commands
    assert.ok(result.ok && result.message.includes('"zero-knowledge proofs"'));
  });

  it("is 1-based: --followup 1 is index 0, --followup 2 is index 1", () => {
    const result1 = resolveFollowUp(SUGGESTIONS, 1);
    const result2 = resolveFollowUp(SUGGESTIONS, 2);
    assert.ok(result1.ok && result2.ok);
    assert.notStrictEqual(
      result1.ok && result1.message,
      result2.ok && result2.message,
    );
    assert.strictEqual(result1.ok && result1.message, SUGGESTIONS[0]);
    assert.strictEqual(result2.ok && result2.message, SUGGESTIONS[1]);
  });
});

// ---------------------------------------------------------------------------
// serializeToYaml
// ---------------------------------------------------------------------------

describe("serializeToYaml", () => {
  it("serializes simple key-value pairs", () => {
    const result = serializeToYaml({ name: "Alice", age: 30 });
    assert.ok(result.includes("name: Alice"));
    assert.ok(result.includes("age: 30"));
  });

  it("serializes null values", () => {
    const result = serializeToYaml({ title: null });
    assert.ok(result.includes("title: null"));
  });

  it("serializes boolean values", () => {
    const result = serializeToYaml({ active: true, deleted: false });
    assert.ok(result.includes("active: true"));
    assert.ok(result.includes("deleted: false"));
  });

  it("serializes multiline strings with block scalar", () => {
    const result = serializeToYaml({ content: "line one\nline two\nline three" });
    assert.ok(result.includes("content: |"));
    assert.ok(result.includes("  line one"));
    assert.ok(result.includes("  line two"));
  });

  it("quotes strings containing colons", () => {
    const result = serializeToYaml({ url: "https://example.com" });
    assert.ok(result.includes('"https://example.com"'));
  });

  it("quotes strings containing hash marks", () => {
    const result = serializeToYaml({ comment: "color #ff0000" });
    assert.ok(result.includes('"color #ff0000"'));
  });

  it("quotes strings that look like YAML booleans", () => {
    const result = serializeToYaml({ value: "true" });
    assert.ok(result.includes('"true"'));
  });

  it("quotes empty strings", () => {
    const result = serializeToYaml({ empty: "" });
    assert.ok(result.includes('empty: ""'));
  });

  it("serializes nested objects", () => {
    const result = serializeToYaml({ chat: { title: "Hello", count: 5 } });
    assert.ok(result.includes("chat:"));
    assert.ok(result.includes("  title: Hello"));
    assert.ok(result.includes("  count: 5"));
  });

  it("serializes arrays of primitives", () => {
    const result = serializeToYaml({ tags: ["a", "b", "c"] });
    assert.ok(result.includes("tags:"));
    assert.ok(result.includes("- a"));
    assert.ok(result.includes("- b"));
  });

  it("serializes arrays of objects", () => {
    const result = serializeToYaml({
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
      ],
    });
    assert.ok(result.includes("messages:"));
    assert.ok(result.includes("role: user"));
    assert.ok(result.includes("role: assistant"));
    assert.ok(result.includes("content: hi"));
    assert.ok(result.includes("content: hello"));
  });

  it("preserves double quotes in unquoted strings", () => {
    const result = serializeToYaml({ note: 'say "hello"' });
    assert.ok(result.includes('note: say "hello"'));
  });

  it("handles deeply nested structures", () => {
    const result = serializeToYaml({
      a: { b: { c: { d: "deep" } } },
    });
    assert.ok(result.includes("      d: deep"));
  });

  it("produces consistent output matching web app YAML format", () => {
    const result = serializeToYaml({
      chat: {
        title: "Test Chat",
        exported_at: "2026-03-21T10:00:00.000Z",
        message_count: 2,
        summary: null,
      },
      messages: [
        {
          role: "user",
          sender: "You",
          model: null,
          timestamp: "2026-03-21T10:00:00.000Z",
          content: "Hello",
        },
      ],
    });
    // Verify structure matches expected chat export format
    assert.ok(result.includes("chat:"));
    assert.ok(result.includes("  title: Test Chat"));
    assert.ok(result.includes("  message_count: 2"));
    assert.ok(result.includes("  summary: null"));
    assert.ok(result.includes("messages:"));
    assert.ok(result.includes("    role: user"));
    assert.ok(result.includes("    sender: You"));
    assert.ok(result.includes("    content: Hello"));
  });
});

// ---------------------------------------------------------------------------
// getExtForLang
// ---------------------------------------------------------------------------

describe("getExtForLang", () => {
  it("maps common languages to correct extensions", () => {
    assert.strictEqual(getExtForLang("javascript"), "js");
    assert.strictEqual(getExtForLang("typescript"), "ts");
    assert.strictEqual(getExtForLang("python"), "py");
    assert.strictEqual(getExtForLang("ruby"), "rb");
    assert.strictEqual(getExtForLang("rust"), "rs");
    assert.strictEqual(getExtForLang("golang"), "go");
    assert.strictEqual(getExtForLang("go"), "go");
    assert.strictEqual(getExtForLang("java"), "java");
    assert.strictEqual(getExtForLang("csharp"), "cs");
    assert.strictEqual(getExtForLang("cpp"), "cpp");
  });

  it("maps web languages correctly", () => {
    assert.strictEqual(getExtForLang("html"), "html");
    assert.strictEqual(getExtForLang("css"), "css");
    assert.strictEqual(getExtForLang("scss"), "scss");
    assert.strictEqual(getExtForLang("json"), "json");
    assert.strictEqual(getExtForLang("yaml"), "yml");
    assert.strictEqual(getExtForLang("xml"), "xml");
  });

  it("maps shell and config languages correctly", () => {
    assert.strictEqual(getExtForLang("shell"), "sh");
    assert.strictEqual(getExtForLang("bash"), "sh");
    assert.strictEqual(getExtForLang("powershell"), "ps1");
    assert.strictEqual(getExtForLang("dockerfile"), "Dockerfile");
    assert.strictEqual(getExtForLang("toml"), "toml");
    assert.strictEqual(getExtForLang("sql"), "sql");
  });

  it("maps Svelte/React frameworks correctly", () => {
    assert.strictEqual(getExtForLang("svelte"), "svelte");
    assert.strictEqual(getExtForLang("vue"), "vue");
    assert.strictEqual(getExtForLang("jsx"), "jsx");
    assert.strictEqual(getExtForLang("tsx"), "tsx");
  });

  it("is case-insensitive", () => {
    assert.strictEqual(getExtForLang("JavaScript"), "js");
    assert.strictEqual(getExtForLang("PYTHON"), "py");
    assert.strictEqual(getExtForLang("TypeScript"), "ts");
  });

  it("falls back to lowercased language name for unknown languages", () => {
    assert.strictEqual(getExtForLang("zig"), "zig");
    assert.strictEqual(getExtForLang("haskell"), "haskell");
    assert.strictEqual(getExtForLang("ELIXIR"), "elixir");
  });

  it("returns 'txt' for empty string", () => {
    assert.strictEqual(getExtForLang(""), "txt");
  });
});

// ---------------------------------------------------------------------------
// CLI command help and local-only behavior
// ---------------------------------------------------------------------------

describe("settings command surface", () => {
  it("lists and switches Teams contexts with the top-level switch-to command", async () => {
    await withTeamsContextMockApi(async ({ apiUrl, tempHome, requests }) => {
      const targetsOutput = await runCliAsync(["switch-to", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      assert.match(targetsOutput, /Available Contexts/);
      assert.match(targetsOutput, /personal/);
      assert.match(targetsOutput, /design \(team-design\)/);
      assert.match(targetsOutput, /engineering \(team-engineering\)/);

      const switchOutput = await runCliAsync(["switch-to", "design", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      assert.match(switchOutput, /Active team: design/);

      const jsonOutput = await runCliAsync(["switch-to", "--json", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      const parsed = JSON.parse(jsonOutput) as { active_team_id?: string; targets?: Array<{ target?: string; active?: boolean }> };
      assert.equal(parsed.active_team_id, "team-design");
      assert.equal(parsed.targets?.find((target) => target.target === "design")?.active, true);

      const enrollmentRequests = requests.filter((request) => request.url === "/v1/account/chat-encryption-key");
      assert.ok(enrollmentRequests.length >= 1, "Team listing enrolls a direct-chat account key");
      assert.ok(enrollmentRequests.every((request) => request.method === "GET"));
      assert.deepEqual(requests.filter((request) => request.url !== "/v1/account/chat-encryption-key"
        && request.url !== "/v1/auth/session").map((request) => `${request.method} ${request.url}`), [
        "GET /v1/teams",
        "GET /v1/teams",
        "GET /v1/teams",
      ]);
    });
  });

  it("supports the team-slug switch-to alias under teams", async () => {
    await withTeamsContextMockApi(async ({ apiUrl, tempHome, requests }) => {
      const output = await runCliAsync(["teams", "design", "switch-to", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      assert.match(output, /Active team: design/);

      const personalOutput = await runCliAsync(["switch-to", "personal", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      assert.match(personalOutput, /Active context: personal/);

      const jsonOutput = await runCliAsync(["switch-to", "--json", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      assert.equal((JSON.parse(jsonOutput) as { active_team_id?: string | null }).active_team_id, null);

      const enrollmentRequests = requests.filter((request) => request.url === "/v1/account/chat-encryption-key");
      assert.ok(enrollmentRequests.length >= 1, "Team listing enrolls a direct-chat account key");
      assert.ok(enrollmentRequests.every((request) => request.method === "GET"));
      assert.deepEqual(requests.filter((request) => request.url !== "/v1/account/chat-encryption-key"
        && request.url !== "/v1/auth/session").map((request) => `${request.method} ${request.url}`), [
        "GET /v1/teams",
        "GET /v1/teams",
      ]);
    });
  });

  it("prints credits for the active personal or team context", async () => {
    await withTeamsContextMockApi(async ({ apiUrl, tempHome, requests }) => {
      const personalCredits = await runCliAsync(["credits", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      assert.match(personalCredits, /Context/);
      assert.match(personalCredits, /personal/);
      assert.match(personalCredits, /Available/);
      assert.match(personalCredits, /75 credits/);

      await runCliAsync(["switch-to", "design", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      const teamCredits = await runCliAsync(["credits", "--api-url", apiUrl], {
        HOME: tempHome,
        USERPROFILE: tempHome,
      });
      assert.match(teamCredits, /Context/);
      assert.match(teamCredits, /team team-design/);
      assert.match(teamCredits, /Available/);
      assert.match(teamCredits, /1200 credits/);

      const enrollmentRequests = requests.filter((request) => request.url === "/v1/account/chat-encryption-key");
      assert.ok(enrollmentRequests.length >= 1, "Team listing enrolls a direct-chat account key");
      assert.ok(enrollmentRequests.every((request) => request.method === "GET"));
      assert.deepEqual(requests.filter((request) => request.url !== "/v1/account/chat-encryption-key"
        && request.url !== "/v1/auth/session").map((request) => `${request.method} ${request.url}`), [
        "GET /v1/settings/billing",
        "GET /v1/teams",
        "GET /v1/teams/team-design/billing",
      ]);
    });
  });

  it("lists predefined settings commands instead of raw passthrough", () => {
    const output = runCli(["settings", "--help"]);
    docAssert("cli-settings-lists-predefined-commands", () => {
      assert.ok(output.includes("Predefined commands only"));
      assert.ok(output.includes("openmates settings account timezone set"));
      assert.ok(output.includes("openmates settings billing gift-card redeem"));
      assert.ok(!output.includes("settings get <path>"));
      assert.ok(!output.includes("settings post <path>"));
    });
  });

  it("shows nested help examples for settings groups", () => {
    const output = runCli(["settings", "billing", "--help"]);
    assert.ok(output.includes("openmates settings billing overview"));
    assert.ok(output.includes("openmates settings billing usage overview"));
    assert.ok(output.includes("e.g. openmates settings billing usage"));
    assert.ok(output.includes("buy-credits bank-transfer"));
    assert.ok(output.includes("gift-card redeem"));
    assert.ok(output.includes("gift-card buy bank-transfer"));
    assert.ok(output.includes("invoices download"));
  });

  it("shows executable help for profile, notifications, mates, and newsletter", () => {
    assert.ok(runCli(["settings", "account", "profile-picture", "--help"]).includes("profile-picture set"));
    assert.ok(runCli(["settings", "notifications", "--help"]).includes("notifications email set"));
    assert.ok(runCli(["settings", "--help"]).includes("notifications list"));
    assert.ok(runCli(["settings", "--help"]).includes("notifications stream"));
    assert.ok(runCli(["settings", "developers", "api-keys", "--help"]).includes("api-keys create"));
    assert.ok(!runCli(["settings", "developers", "api-keys", "create", "--help"]).includes("web-only"));
    assert.ok(runCli(["settings", "mates", "--help"]).includes("mates list"));
    assert.ok(runCli(["settings", "newsletter", "--help"]).includes("newsletter subscribe"));
  });

  it("rejects raw settings passthrough before auth or network", () => {
    docAssert("cli-settings-rejects-raw-passthrough", () => {
      assert.throws(
        () => runCli(["settings", "get", "billing"]),
        /Raw settings passthrough is no longer supported/,
      );
    });
  });

  it("rejects account deletion verification codes passed as flags", () => {
    assert.throws(
      () => runCli(["settings", "account", "delete", "--email-code", "123456"]),
      /verification codes must be entered through interactive prompts/,
    );
  });

  it("prints web-only help for security sessions", () => {
    const output = runCli(["settings", "security", "sessions"]);
    assert.ok(output.includes("Session management is web-only"));
    assert.ok(output.includes("#settings/account/security/sessions"));
  });

  it("lists mates without auth or network", () => {
    const output = runCli(["settings", "mates", "list", "--json"]);
    const parsed = JSON.parse(output) as Array<{ id: string; mention: string }>;
    assert.ok(parsed.some((mate) => mate.id === "software_development"));
    assert.ok(parsed.some((mate) => mate.mention === "@mate:general_knowledge"));
  });

  it("prints the server-provided short issue ID for report creation", async () => {
    await withReportIssueMockApi(async ({ apiUrl, tempHome, requests }) => {
      const output = await runCliAsync(
        ["settings", "report-issue", "create", "--title", "Bug", "--body", "What happened", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );

      assert.match(output, /Issue reference:\s+K7M2Q/);
      assert.match(output, /Internal issue ID:\s+a3d966e2-3d50-4f3a-b208-31ee218afe12/);
      assert.deepEqual(requests.map((request) => `${request.method} ${request.url}`), [
        "POST /v1/settings/issues",
      ]);
    });
  });

  it("preserves both report issue IDs in JSON create and status output", async () => {
    await withReportIssueMockApi(async ({ apiUrl, tempHome, requests }) => {
      const createOutput = await runCliAsync(
        ["settings", "report-issue", "create", "--title", "Bug", "--body", "What happened", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      const create = JSON.parse(createOutput) as { issue_id?: string; short_issue_id?: string };
      assert.equal(create.issue_id, "a3d966e2-3d50-4f3a-b208-31ee218afe12");
      assert.equal(create.short_issue_id, "K7M2Q");

      const statusOutput = await runCliAsync(
        ["settings", "report-issue", "status", "K7M2Q", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      const status = JSON.parse(statusOutput) as { id?: string; short_issue_id?: string };
      assert.equal(status.id, "a3d966e2-3d50-4f3a-b208-31ee218afe12");
      assert.equal(status.short_issue_id, "K7M2Q");
      assert.deepEqual(requests.map((request) => `${request.method} ${request.url}`), [
        "POST /v1/settings/issues",
        "GET /v1/settings/issues/K7M2Q/status",
      ]);
    });
  });

  it("prints bank-transfer references in invoice list output", async () => {
    await withBillingInvoicesMockApi(async ({ apiUrl, tempHome, requests }) => {
      const output = await runCliAsync(
        ["settings", "billing", "invoices", "list", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      assert.match(output, /Bank transfer reference/);
      assert.match(output, /OM-CLI-PENDING/);
      assert.match(output, /OM-CLI-COMPLETED/);
      assert.match(output, /\[pending\]/);
      assert.match(output, /\[completed\]/);
      assert.deepEqual(requests.map((request) => `${request.method} ${request.url}`), [
        "GET /v1/payments/invoices",
      ]);
    });
  });

  it("fetches fast usage overview rollups with requested granularity", async () => {
    await withUsageMockApi(async ({ apiUrl, tempHome, requests }) => {
      const output = await runCliAsync(
        ["settings", "billing", "usage", "overview", "--granularity", "weekly", "--weeks", "4", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      const parsed = JSON.parse(output) as { granularity?: string; totals?: { credits?: number } };
      assert.equal(parsed.granularity, "weekly");
      assert.equal(parsed.totals?.credits, 42);
      assert.deepEqual(requests.map((request) => `${request.method} ${request.url}`), [
        "GET /v1/settings/usage/overview?granularity=weekly&weeks=4",
      ]);
    });
  });

  it("fetches usage details and chat totals", async () => {
    await withUsageMockApi(async ({ apiUrl, tempHome, requests }) => {
      const detailsOutput = await runCliAsync(
        ["settings", "billing", "usage", "details", "--type", "chat", "--identifier", "chat-1", "--month", "2026-08", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      const totalOutput = await runCliAsync(
        ["settings", "billing", "usage", "chat-total", "--chat-id", "chat-1", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );

      assert.equal((JSON.parse(detailsOutput) as { count?: number }).count, 1);
      assert.equal((JSON.parse(totalOutput) as { total_credits?: number }).total_credits, 42);
      assert.deepEqual(requests.map((request) => `${request.method} ${request.url}`), [
        "GET /v1/settings/usage/details?type=chat&identifier=chat-1&year_month=2026-08",
        "GET /v1/settings/usage/chat-total?chat_id=chat-1",
      ]);
    });
  });
});

describe("learning-mode command surface", () => {
  it("is listed in global help and has contextual help", () => {
    assert.match(runCli(["help"]), /openmates learning-mode \[--help\]/);
    const output = runCli(["learning-mode", "--help"]);
    assert.match(output, /openmates learning-mode status/);
    assert.match(output, /openmates learning-mode enable --age-group <group>/);
    assert.match(output, /openmates learning-mode disable/);
    assert.match(output, /--no-collaborative-build/);
    assert.match(output, /openmates learning-mode collaborative <on\|off>/);
  });

  it("prints collaborative build in the text status", async () => {
    await withLearningModeMockApi(async ({ apiUrl, tempHome }) => {
      const output = await runCliAsync(
        ["learning-mode", "status", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      assert.match(output, /Collaborative build: on/);
    });
  });

  it("forwards the collaborative build choice and toggles it", async () => {
    await withLearningModeMockApi(async ({ apiUrl, tempHome, requests }) => {
      const env = { HOME: tempHome, USERPROFILE: tempHome };
      await runCliAsync(
        ["learning-mode", "enable", "--age-group", "16_18", "--passcode", "teach-1234", "--no-collaborative-build", "--json", "--api-url", apiUrl],
        env,
      );
      await runCliAsync(
        ["learning-mode", "collaborative", "on", "--passcode", "teach-1234", "--json", "--api-url", apiUrl],
        env,
      );
      await runCliAsync(["learning-mode", "collaborative", "off", "--json", "--api-url", apiUrl], env);

      assert.deepEqual(requests, [
        {
          method: "POST",
          url: "/v1/learning-mode/activate",
          body: { age_group: "16_18", passcode: "teach-1234", collaborative_build: false },
        },
        {
          method: "POST",
          url: "/v1/learning-mode/collaborative",
          body: { enabled: true, passcode: "teach-1234" },
        },
        {
          method: "POST",
          url: "/v1/learning-mode/collaborative",
          body: { enabled: false },
        },
      ]);
    });
  });

  it("prints authenticated status as JSON", async () => {
    await withLearningModeMockApi(async ({ apiUrl, tempHome, requests }) => {
      const output = await runCliAsync(
        ["learning-mode", "status", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      const parsed = JSON.parse(output) as Record<string, unknown>;
      assert.equal(parsed.enabled, true);
      assert.equal(parsed.age_group, "13_15");
      assert.deepEqual(requests.map((request) => `${request.method} ${request.url}`), [
        "GET /v1/learning-mode",
      ]);
    });
  });

  it("activates and deactivates through the dedicated API", async () => {
    await withLearningModeMockApi(async ({ apiUrl, tempHome, requests }) => {
      await runCliAsync(
        ["learning-mode", "enable", "--age-group", "16_18", "--passcode", "teach-1234", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      await runCliAsync(
        ["learning-mode", "disable", "--passcode", "teach-1234", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );

      assert.deepEqual(requests, [
        {
          method: "POST",
          url: "/v1/learning-mode/activate",
          body: { age_group: "16_18", passcode: "teach-1234" },
        },
        {
          method: "POST",
          url: "/v1/learning-mode/deactivate",
          body: { passcode: "teach-1234" },
        },
      ]);
    });
  });
});

describe("workspace ask fallback chat", () => {
  it("lets regular chats opt out of task update jobs", async () => {
    await withWorkspaceAskFallbackChatMock(async ({ apiUrl, tempHome, chatMessages, clientCapabilities }) => {
      const output = await runCliAsync(
        ["chats", "new", "Create a deterministic test chat", "--json", "--no-task-update-jobs", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      const parsed = JSON.parse(output) as { status?: string; chatId?: string };

      assert.equal(parsed.status, "completed");
      assert.equal(typeof parsed.chatId, "string");
      assert.deepEqual(chatMessages, ["Create a deterministic test chat"]);
      assert.deepEqual(clientCapabilities, [["project_file_jobs", "remote_command_jobs"]]);
    });
  });

  it("starts a saved chat with the original instruction when workflow ask falls back", async () => {
    await withWorkspaceAskFallbackChatMock(async ({ apiUrl, tempHome, frameTypes, requestPaths, chatMessages, clientCapabilities }) => {
      const instruction = "add a Discord notification to all my workflows once they are done";
      const output = await runCliAsync(
        ["workflows", "ask", instruction, "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      const parsed = JSON.parse(output) as {
        status?: string;
        chatId?: string;
        assistant?: string;
        workspace_ask_fallback?: { outcome?: string; fallback_message?: string; namespace?: string };
      };

      assert.equal(parsed.status, "completed");
      assert.equal(typeof parsed.chatId, "string");
      assert.match(parsed.chatId ?? "", /^[0-9a-f-]{36}$/i);
      assert.equal(parsed.assistant, "I can help narrow this down. Which workflow should I update?");
      assert.deepEqual(parsed.workspace_ask_fallback, {
        outcome: "fallback_to_chat",
        fallback_message: "clarification required before applying workspace ask",
        namespace: "workflow",
      });
      assert.deepEqual(chatMessages, [instruction]);
      assert.ok(requestPaths.includes("POST /v1/workflows/ask"));
      assert.ok(requestPaths.includes("GET /v1/settings/export-account-data?include_usage=false&include_invoices=false"));
      assert.deepEqual(clientCapabilities, [["project_file_jobs", "remote_command_jobs"]]);
      assert.ok(frameTypes.includes("chat_turn_preflight"));
      assert.ok(frameTypes.includes("chat_message_added"));
    });
  });
});

describe("incognito command surface", () => {
  it("does not expose stored incognito history", () => {
    const output = runCli(["chats", "incognito-history"]);
    assert.ok(output.includes("Incognito chats are not stored"));
  });

  it("returns empty unstored incognito history in JSON mode", () => {
    const output = runCli(["chats", "incognito-history", "--json"]);
    const parsed = JSON.parse(output);
    assert.deepEqual(parsed.history, []);
    assert.strictEqual(parsed.stored, false);
  });
});

describe("unauthenticated example chats", () => {
  it("lists public example chats without a session", () => {
    const output = runCliWithoutSession(["chats", "list", "--json"]);
    const parsed = JSON.parse(output) as { chats: Array<{ source?: string; title?: string; id?: string }> };
    assert.ok(parsed.chats.length > 0);
    assert.ok(parsed.chats.every((chat) => chat.source === "example"));
    assert.ok(parsed.chats.some((chat) => chat.id === "example-gigantic-airplanes"));
  });

  it("labels example chats in human list output", () => {
    const output = runCliWithoutSession(["chats", "list", "--limit", "1"]);
    assert.ok(output.includes("Example chats"));
    assert.ok(output.includes("EXAMPLE CHAT"));
  });

  it("shows an example chat with an explicit example banner", () => {
    const output = runCliWithoutSession(["chats", "show", "example-gigantic-airplanes"]);
    assert.ok(output.includes("EXAMPLE CHAT"));
    assert.ok(output.includes("Gigantic airplanes for transporting rocket and airplane parts"));
    assert.ok(output.includes("This is a public example chat"));
  });

  it("lists files for a public generated-audio example chat without a session", () => {
    const output = runCliWithoutSession([
      "chats",
      "files",
      "example-community-garden-volunteer-chime",
      "--json",
    ]);
    const parsed = JSON.parse(output) as {
      source?: string;
      count?: number;
      files?: Array<{ title?: string; type?: string; url?: string; metadata?: string }>;
    };

    assert.equal(parsed.source, "example");
    assert.equal(parsed.count, 1);
    assert.equal(parsed.files?.[0]?.title, "community-garden-volunteer-chime.mp3");
    assert.equal(parsed.files?.[0]?.type, "audio");
    assert.equal(parsed.files?.[0]?.url, "/store-examples/community-garden-volunteer-chime.mp3");
    assert.match(parsed.files?.[0]?.metadata ?? "", /Audio/);
  });

  it("lists code files for public example chats without a session", () => {
    const output = runCliWithoutSession(["chats", "files", "example-screenshot-to-html-pricing", "--json"]);
    const parsed = JSON.parse(output) as { files?: Array<{ title?: string; type?: string; node_type?: string }> };

    assert.ok(parsed.files?.some((file) => file.title === "index.html" && file.type === "code"));
    assert.ok(parsed.files?.every((file) => file.node_type));
  });

  it("returns signup_required before reading anonymous file references", () => {
    const result = runCliWithoutSessionResult([
      "chats",
      "new",
      "summarize @/tmp/openmates-anonymous-file-that-must-not-be-read.txt",
      "--json",
    ]);
    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(result.stdout) as { status?: string; reason?: string; signup_required?: boolean };
    assert.equal(parsed.status, "signup_required");
    assert.equal(parsed.reason, "file_upload_requires_signup");
    assert.equal(parsed.signup_required, true);
  });

  it("sends anonymous text chat through the anonymous API without a session", async () => {
    await withAnonymousMockApi(async ({ apiUrl, requests, tempHome }) => {
      const output = await runCliAsync(
        ["chats", "new", "Reply with exactly: anonymous inference ok", "--json", "--api-url", apiUrl],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      const parsed = JSON.parse(output) as { status?: string; assistant?: string };
      assert.equal(parsed.status, "completed");
      assert.equal(parsed.assistant, "anonymous inference ok");
      assert.equal(requests.length, 1);
      assert.equal(requests[0].plaintext_message, "Reply with exactly: anonymous inference ok");
      assert.equal(typeof requests[0].anonymous_id, "string");
    });
  });

  it("sends API-key chat through SDK mode without a local session or anonymous fallback", async () => {
    await withSdkChatMockApi(async ({ apiUrl, apiKey, requests }) => {
      const createOutput = await runCliAsync([
        "--api-url", apiUrl,
        "--api-key", apiKey,
        "chats", "new", "Workflow chat delivery test", "--json",
      ]);
      const created = JSON.parse(createOutput) as {
        status?: string;
        chat_id?: string | null;
        assistant?: string;
        modelName?: string | null;
      };
      assert.equal(created.status, "completed");
      assert.equal(created.assistant, "api-key stateless chat ok");
      assert.equal(created.modelName, "test-model");
      assert.equal(created.chat_id, null);
      assert.equal(requests[0]?.url, "/v1/sdk/chats");
      assert.equal(requests[0]?.body?.message, "Workflow chat delivery test");
      assert.equal(requests[0]?.body?.save_to_account, false);
      assert.equal(requests.some((request) => request.url === "/v1/anonymous/chat/stream"), false);
    });
  });

  it("shows API-key chat history through bounded windows by default", async () => {
    await withSdkChatMockApi(async ({ apiUrl, apiKey, requests }) => {
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "--api-key", apiKey,
        "chats", "show", SDK_CHAT_TEST_ID, "--json",
      ]);
      const parsed = JSON.parse(output) as { messages?: Array<{ content?: string }>; has_more_before?: boolean };

      assert.equal(parsed.messages?.[0]?.content, "latest window");
      assert.equal(parsed.has_more_before, true);
      assert.deepEqual(requests.map((request) => request.url), [
        `/v1/sdk/chats/${SDK_CHAT_TEST_ID}/messages?direction=latest&limit=30`,
      ]);
    });
  });

  it("shows API-key full chat history only with --all", async () => {
    await withSdkChatMockApi(async ({ apiUrl, apiKey, requests }) => {
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "--api-key", apiKey,
        "chats", "show", SDK_CHAT_TEST_ID, "--json", "--all",
      ]);
      const parsed = JSON.parse(output) as { messages?: Array<{ content?: string }>; has_more_before?: boolean };

      assert.equal(parsed.messages?.[0]?.content, "full history");
      assert.equal(parsed.has_more_before, undefined);
      assert.deepEqual(requests.map((request) => request.url), [
        `/v1/sdk/chats/${SDK_CHAT_TEST_ID}`,
      ]);
    });
  });

  it("falls back to authenticated ai.ask when an API key lacks SDK chat scope", async () => {
    await withSdkChatDeniedAiAskMockApi(async ({ apiUrl, apiKey, requests }) => {
      const output = await runCliAsync([
        "--api-url", apiUrl,
        "--api-key", apiKey,
        "chats", "new", "Search the web for OpenMates", "--json",
      ]);
      const parsed = JSON.parse(output) as { status?: string; assistant?: string; chat_id?: string | null };
      assert.equal(parsed.status, "completed");
      assert.equal(parsed.assistant, "fallback ai ask ok");
      assert.equal(parsed.chat_id, null);
      assert.deepEqual(requests.map((request) => request.url), [
        "/v1/sdk/chats",
        "/v1/apps/ai/skills/ask",
      ]);
      assert.deepEqual(requests[1]?.body?.messages, [
        { role: "user", content: "Search the web for OpenMates" },
      ]);
      assert.equal(requests[1]?.body?.apps_enabled, true);
    });
  });

  it("redacts PII in anonymous chat by default", async () => {
    await withAnonymousMockApi(async ({ apiUrl, requests, tempHome }) => {
      await runCliAsync(
        [
          "chats",
          "new",
          "Email sarah@example.com or call +1 (555) 123-4567.",
          "--json",
          "--api-url",
          apiUrl,
        ],
        { HOME: tempHome, USERPROFILE: tempHome },
      );

      assert.equal(requests.length, 1);
      assert.equal(
        requests[0].plaintext_message,
        "Email [EMAIL_1_com] or call [PHONE_1_567].",
      );
    });
  });

  // contract-test: direct surface=cli assertions=pii.secrets.always-hidden
  it("still hides secrets when anonymous chat opts out of detection", async () => {
    await withAnonymousMockApi(async ({ apiUrl, requests, tempHome }) => {
      await runCliAsync(
        ["chats", "new", "Email sarah@example.com the key sk-abcdefghijklmnopqrstuvwxyz123456 please", "--json", "--api-url", apiUrl, "--no-pii-detection"],
        { HOME: tempHome, USERPROFILE: tempHome },
      );
      assert.equal(requests.length, 1);
      assert.ok(!JSON.stringify(requests[0]).includes("sk-abcdefghijklmnopqrstuvwxyz123456"));
      assert.match(String(requests[0].plaintext_message), /^Email sarah@example\.com the key \[[A-Za-z0-9_]+\] please$/);
    });
  });

  it("keeps raw PII when anonymous chat opts out", async () => {
    await withAnonymousMockApi(async ({ apiUrl, requests, tempHome }) => {
      await runCliAsync(
        [
          "chats",
          "new",
          "Email sarah@example.com or call +1 (555) 123-4567.",
          "--json",
          "--api-url",
          apiUrl,
          "--no-pii-detection",
        ],
        { HOME: tempHome, USERPROFILE: tempHome },
      );

      assert.equal(requests.length, 1);
      assert.equal(
        requests[0].plaintext_message,
        "Email sarah@example.com or call +1 (555) 123-4567.",
      );
    });
  });
});

describe("documented CLI command reference", () => {
  it("account export command writes the V1 archive layout from downloaded chunks", async () => {
    const tempHome = join(tmpdir(), `openmates-cli-account-export-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const stateDir = join(tempHome, ".openmates");
    const outputDir = join(tempHome, "export-dir");
    const requests: string[] = [];
    mkdirSync(stateDir, { recursive: true });
    const server = createServer(async (request, response) => {
      requests.push(`${request.method ?? "GET"} ${request.url ?? ""}`);
      if (request.method === "POST" && request.url === "/v1/account-exports") {
        await readJsonBody(request);
        writeJson(response, { export: { export_id: "export-1", status: "queued" } });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/account-exports/export-1") {
        writeJson(response, { export: { export_id: "export-1", status: "complete" } });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/account-exports/export-1/manifest") {
        writeJson(response, {
          manifest: {
            export_id: "export-1",
            schema_version: "account-export-v1",
            selected_domains: ["chats"],
            filters: {},
            report: { status: "queued", redactions: ["api_key"], failures: [] },
          },
        });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/account-exports/export-1/chunks") {
        writeJson(response, { chunks: [{ chunk_id: "chats-0001", domain: "chats", sequence: 1, status: "ready" }] });
        return;
      }
      if (request.method === "GET" && request.url === "/v1/account-exports/export-1/chunks/chats-0001") {
        writeJson(response, {
          chunk: {
            chunk_id: "chats-0001",
            domain: "chats",
            sequence: 1,
            status: "ready",
            payload: { source: "chats", items: [{ id: "chat-1", title: "Exported Chat", messages: [{ role: "user", content: "Hello" }] }] },
          },
        });
        return;
      }
      if (request.method === "POST" && request.url === "/v1/account-exports/export-1/complete") {
        writeJson(response, { export: { export_id: "export-1", status: "complete" } });
        return;
      }
      writeJsonStatus(response, 404, { detail: "not found" });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    writeFileSync(join(stateDir, "session.json"), `${JSON.stringify({
      apiUrl: `http://127.0.0.1:${address.port}`,
      sessionId: "session-1",
      wsToken: "ws-token",
      cookies: { auth_refresh_token: "refresh-token" },
      masterKeyExportedB64: Buffer.alloc(32).toString("base64"),
      hashedEmail: "hashed-email",
      userEmailSalt: "salt",
      createdAt: Date.now(),
    })}\n`);

    try {
      const stdout = await runCliAsync(["account", "export", "--domains", "chats", "--format", "directory", "--output", outputDir, "--json"], {
        HOME: tempHome,
        USERPROFILE: tempHome,
        // CI exports its own API URL, which would win over the session file's mock server.
        OPENMATES_API_URL: `http://127.0.0.1:${address.port}`,
      });
      const result = JSON.parse(stdout) as { archive?: { output?: string } };
      assert.equal(result.archive?.output, outputDir);
      assert.ok(existsSync(join(outputDir, "README.md")));
      assert.ok(existsSync(join(outputDir, "manifest.yml")));
      assert.ok(existsSync(join(outputDir, "export-report.yml")));
      assert.ok(existsSync(join(outputDir, "domains", "chats.json")));
      assert.ok(existsSync(join(outputDir, "chats", "chat-1.md")));
      assert.ok(requests.includes("GET /v1/account-exports/export-1/chunks/chats-0001"));
      assert.doesNotMatch(readFileSync(join(outputDir, "export-report.yml"), "utf-8"), /api_key/);

      const statusStdout = await runCliAsync(["account", "export", "status", "export-1", "--json"], {
        HOME: tempHome,
        USERPROFILE: tempHome,
        // CI exports its own API URL, which would win over the session file's mock server.
        OPENMATES_API_URL: `http://127.0.0.1:${address.port}`,
      });
      assert.equal((JSON.parse(statusStdout) as { export?: { status?: string } }).export?.status, "complete");
      assert.equal(requests.filter((request) => request === "POST /v1/account-exports").length, 1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it("top-level help lists the user guide command categories", () => {
    const output = runCli(["--help"]);
    const doc = readRepoText("docs/user-guide/cli/README.md");
    docAssert("cli-readme-lists-command-categories", () => {
      for (const command of [
        "login",
        "signup",
        "logout",
        "whoami",
        "chats",
        "apps",
        "settings",
        "benchmark",
        "embeds",
        "mentions",
        "remote-access",
        "inspirations",
        "newchatsuggestions",
        "server",
        "docs",
      ]) {
        assert.ok(output.includes(command), `expected top-level help to mention ${command}`);
        assert.ok(doc.includes(command), `expected user guide overview to mention ${command}`);
      }
      assert.ok(!doc.includes("e2e provision-auth-accounts"));
    });
    docAssert("cli-authentication-uses-pair-login-command", () => {
      assert.ok(output.includes("login"));
      assert.ok(!output.includes("password"));
    });
  });

  it("npm README onboarding matches the current command surface", () => {
    const readme = readRepoText("frontend/packages/openmates-cli/README.md");
    const help = runCli(["--help"]);
    docAssert("cli-npm-readme-onboarding-matches-command-surface", () => {
      for (const command of ["login", "signup", "chats", "apps", "settings", "benchmark", "server", "docs", "remote-access"]) {
        assert.ok(help.includes(command), `expected help to mention ${command}`);
        assert.ok(readme.includes(`openmates ${command}`), `expected README to include openmates ${command}`);
      }
      assert.ok(readme.includes("openmates apps code run"));
      assert.ok(readme.includes("openmates settings account export data --json"));
      assert.ok(readme.includes("Predefined settings commands"));
      assert.ok(!readme.includes("settings get /v1/settings"));
      assert.ok(!readme.includes("BLOCKED_SETTINGS_POST_PATHS"));
      assert.ok(readme.includes("BLOCKED_SETTINGS_MUTATE_PATHS"));
    });
  });

  it("public server help excludes private official-cloud operator options", () => {
    const help = runCli(["server", "--help"]);
    for (const privateTerm of [
      "--official-cloud",
      "--deployment-mode",
      "--openmatescloud-path",
      "OpenMatesCloud",
    ]) {
      assert.ok(!help.includes(privateTerm), `expected server help to omit ${privateTerm}`);
    }
  });

  it("benchmark docs cover benchmark help options", () => {
    const doc = readRepoText("docs/user-guide/cli/benchmarks.md");
    const help = runCli(["benchmark", "--help"]);
    docAssert("cli-benchmark-docs-cover-help", () => {
      for (const fragment of [
        "benchmark model <provider/model>",
        "--confirm-spend-credits",
        "--dry-run",
        "--compare",
        "--suite",
        "--case",
        "--extensive-size",
        "--parallel",
        "--judge-model",
        "--image",
        "--output",
        "--json",
      ]) {
        assert.ok(help.includes(fragment), `expected benchmark help to mention ${fragment}`);
        assert.ok(doc.includes(fragment), `expected benchmark docs to mention ${fragment}`);
      }
      assert.ok(doc.includes("1` to `5"));
      assert.ok(doc.includes("scores `4` and `5` pass"));
    });
  });

  it("authentication docs cover both pair login and terminal signup", () => {
    const doc = readRepoText("docs/user-guide/cli/authentication.md");
    const signupHelp = runCli(["signup", "--help"]);
    docAssert("cli-authentication-docs-cover-login-and-signup", () => {
      assert.ok(doc.includes("openmates login"));
      assert.ok(doc.includes("openmates signup"));
      assert.ok(doc.includes("hidden prompts"));
      assert.ok(signupHelp.includes("--backup-codes-output"));
      assert.ok(!doc.includes("pair-auth only"));
    });
  });

  it("settings docs cover executable notification commands", () => {
    const doc = readRepoText("docs/user-guide/cli/settings.md");
    const help = runCli(["settings", "notifications", "--help"]);
    docAssert("cli-settings-docs-cover-notification-commands", () => {
      for (const command of [
        "notifications status",
        "notifications list",
        "notifications stream",
        "notifications email set",
        "notifications backup set",
      ]) {
        assert.ok(help.includes(command), `expected settings help to mention ${command}`);
        assert.ok(doc.includes(`openmates settings ${command}`), `expected settings docs to mention ${command}`);
      }
    });
  });

  it("apps docs cover code run commands exposed by help", () => {
    const doc = readRepoText("docs/user-guide/cli/apps-and-skills.md");
    const help = runCli(["apps", "--help"]);
    docAssert("cli-apps-docs-cover-code-run-commands", () => {
      for (const fragment of [
        "apps code run --language",
        "apps code run --entry main.py --file",
        "apps code run --entry main.py --dir",
        "apps models3d search --query benchy",
      ]) {
        assert.ok(help.includes(fragment), `expected app help to mention ${fragment}`);
        assert.ok(doc.includes(`openmates ${fragment}`), `expected apps docs to mention openmates ${fragment}`);
      }
    });
  });

  it("rejects generic models3d app-skill execution", () => {
    const result = runCliWithoutSessionResult([
      "apps",
      "models3d",
      "generate",
      "--image",
      "./chair.png",
    ]);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Generic app-skill CLI execution is not supported/);
    assert.match(result.stderr, /openmates apps skill-info models3d generate/);
  });

  it("docs command reference matches docs help", () => {
    const doc = readRepoText("docs/user-guide/cli/docs.md");
    const help = runCli(["docs", "--help"]);
    docAssert("cli-docs-command-reference-matches-help", () => {
      for (const command of ["docs list", "docs search", "docs show", "docs download"]) {
        assert.ok(help.includes(command), `expected docs help to mention ${command}`);
        assert.ok(doc.includes(`openmates ${command}`), `expected docs reference to mention ${command}`);
      }
      assert.ok(doc.includes("docs download --all"));
      assert.ok(!doc.includes("docs get"));
    });
  });

  it("chat help lists documented chat operations", () => {
    const output = runCli(["chats", "--help"]);
    docAssert("cli-chats-help-lists-chat-operations", () => {
      for (const operation of ["list", "search", "show", "send", "share", "download", "delete", "incognito"]) {
        assert.ok(output.includes(operation), `expected chat help to mention ${operation}`);
      }
    });
  });

  it("chat docs cover logged-out example chat behavior", () => {
    const doc = readRepoText("docs/user-guide/cli/chats.md");
    const output = runCliWithoutSession(["chats", "list", "--limit", "1"]);
    docAssert("cli-unauthenticated-example-chats", () => {
      assert.ok(output.includes("EXAMPLE CHAT"));
      assert.ok(doc.includes("public example chats"));
      assert.ok(doc.includes("EXAMPLE CHAT"));
      assert.ok(doc.includes("openmates chats show example-gigantic-airplanes"));
    });
  });

  it("embeds and mentions help list sharing and mention operations", () => {
    const embeds = runCli(["embeds", "--help"]);
    const mentions = runCli(["mentions", "--help"]);
    docAssert("cli-embeds-sharing-help-lists-commands", () => {
      assert.ok(embeds.includes("share"));
      assert.ok(mentions.includes("search"));
    });
  });

  it("embeds docs cover Remotion video create terminal rendering", () => {
    const doc = readRepoText("docs/user-guide/cli/embeds-and-sharing.md");
    const renderer = readRepoText("frontend/packages/openmates-cli/src/embedRenderers.ts");
    docAssert("cli-embeds-docs-cover-remotion-video-create", () => {
      assert.ok(renderer.includes('case "videos/create"'));
      assert.ok(renderer.includes("Run again after rendering finishes"));
      assert.ok(doc.includes("videos/create"));
      assert.ok(doc.includes("Run the command again after rendering finishes"));
    });
  });
});
