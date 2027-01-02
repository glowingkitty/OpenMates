// frontend/packages/ui/src/services/__tests__/websocketService.test.ts
// Regression coverage for low-level WebSocket message routing.
// Some server events can arrive during cold boot before ChatSync registers its
// handlers. These tests guard the tiny replay buffer used for recovery jobs so
// encrypted completion recovery does not lose an availability announcement.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isWebSocketConnectionChanged, WEBSOCKET_CONNECTION_CHANGED, webSocketService } from "../websocketService";
import * as wsTracing from "../tracing/wsSpans";
import { authStore } from "../../stores/authState";
import { notificationStore } from "../../stores/notificationStore";
import { registerVectorBackedWsUnit } from "../rustCore/__tests__/wsVectorBackedUnit";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("webSocketService early message replay", () => {
  beforeEach(() => {
    webSocketService.clearHandlers("recovery_jobs_available");
    (webSocketService as unknown as { earlyMessagesByType: Map<string, unknown[]> })
      .earlyMessagesByType
      .clear();
  });

  // contract-test: direct surface=gui.web assertions=chats.sync.key-gated-recovery,chats.completion.recovery-takeover
  it("replays buffered recovery availability once when the handler registers", async () => {
    const payload = { jobs: [{ job_id: "job-1" }] };
    (webSocketService as unknown as {
      bufferEarlyMessage: (messageType: string, payload: unknown) => void;
    }).bufferEarlyMessage("recovery_jobs_available", payload);

    const handler = vi.fn();
    webSocketService.on("recovery_jobs_available", handler);

    await vi.waitFor(() => {
      expect(handler).toHaveBeenCalledWith(payload);
    });
    expect(handler).toHaveBeenCalledTimes(1);

    const laterHandler = vi.fn();
    webSocketService.on("recovery_jobs_available", laterHandler);
    await Promise.resolve();

    expect(laterHandler).not.toHaveBeenCalled();
    webSocketService.off("recovery_jobs_available", handler);
    webSocketService.off("recovery_jobs_available", laterHandler);
  });
});

describe("webSocketService recovery protocol errors", () => {
  // contract-test: supporting surface=gui.web assertions=chats.completion.lease-fenced
  it("does not emit a global server error for retryable recovery version conflicts", () => {
    const consoleDebug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handlers = (webSocketService as unknown as {
      messageHandlers: Map<string, Array<(payload: unknown) => void>>;
    }).messageHandlers.get("error");

    expect(handlers?.length).toBeGreaterThan(0);
    handlers?.[0]?.({
      code: "version_conflict",
      job_id: "job-1",
      request_id: "request-1",
      message: "Encrypted completion recovery was rejected.",
    });

    expect(consoleDebug).toHaveBeenCalledWith(
      "[WebSocketService] Received retryable recovery protocol error:",
      expect.objectContaining({ code: "version_conflict" }),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      "[WebSocketService] Received error message from server:",
      expect.anything(),
    );
  });

  // contract-test: supporting surface=gui.web assertions=chats.completion.lease-fenced
  it("does not emit a global server error for retryable recovery lease conflicts", () => {
    const consoleDebug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handlers = (webSocketService as unknown as {
      messageHandlers: Map<string, Array<(payload: unknown) => void>>;
    }).messageHandlers.get("error");

    handlers?.[0]?.({
      code: "lease_conflict",
      job_id: "job-1",
      request_id: "request-1",
      message: "Encrypted completion recovery was rejected.",
    });

    expect(consoleDebug).toHaveBeenCalledWith(
      "[WebSocketService] Received retryable recovery protocol error:",
      expect.objectContaining({ code: "lease_conflict" }),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      "[WebSocketService] Received error message from server:",
      expect.anything(),
    );
  });

  // contract-test: supporting surface=gui.web assertions=chats.completion.lease-fenced
  it("does not emit a global server error for stale recovery jobs", () => {
    const consoleDebug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handlers = (webSocketService as unknown as {
      messageHandlers: Map<string, Array<(payload: unknown) => void>>;
    }).messageHandlers.get("error");

    handlers?.[0]?.({
      code: "recovery_job_not_found",
      job_id: "job-1",
      request_id: "request-1",
      message: "Recovery job is no longer available.",
    });

    expect(consoleDebug).toHaveBeenCalledWith(
      "[WebSocketService] Received retryable recovery protocol error:",
      expect.objectContaining({ code: "recovery_job_not_found" }),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      "[WebSocketService] Received error message from server:",
      expect.anything(),
    );
  });

  // contract-test: supporting surface=gui.web assertions=chats.completion.lease-fenced
  it("does not toast an output another open client already acknowledged", () => {
    const consoleDebug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handlers = (webSocketService as unknown as {
      messageHandlers: Map<string, Array<(payload: unknown) => void>>;
    }).messageHandlers.get("error");

    handlers?.[0]?.({
      code: "recovery_output_not_found",
      job_id: "record-1",
      request_id: "request-1",
      message: "Encrypted completion recovery was rejected.",
    });

    expect(consoleDebug).toHaveBeenCalledWith(
      "[WebSocketService] Received retryable recovery protocol error:",
      expect.objectContaining({ code: "recovery_output_not_found" }),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      "[WebSocketService] Received error message from server:",
      expect.anything(),
    );
  });

  // contract-test: supporting surface=gui.web assertions=chats.completion.lease-fenced
  it("does not emit a global server error for stale legacy recovery persistence", () => {
    const consoleDebug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handlers = (webSocketService as unknown as {
      messageHandlers: Map<string, Array<(payload: unknown) => void>>;
    }).messageHandlers.get("error");

    handlers?.[0]?.({
      code: "recovery_persistence_required",
      message: "This saved-chat completion must use encrypted recovery persistence.",
    });

    expect(consoleDebug).toHaveBeenCalledWith(
      "[WebSocketService] Received retryable recovery protocol error:",
      expect.objectContaining({ code: "recovery_persistence_required" }),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      "[WebSocketService] Received error message from server:",
      expect.anything(),
    );
  });
});

describe("webSocketService message dispatch", () => {
  // contract-test: direct surface=gui.web assertions=video-call.chat.launch-and-provider,video-call.privacy
  it("sends the strict four-field call bootstrap unchanged under active tracing and without logging its wrapped key", async () => {
    const service = webSocketService as unknown as { ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    const span = vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => callback());
    const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation((payload) => { payload._traceparent = "active-trace"; });
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const payload = { chat_id: "chat", encrypted_chat_key: "private-wrapped-key", created_at: 1_700_000_000, voice_call_bootstrap: true };
    await webSocketService.sendMessage("voice_call_chat_prepare", payload, { expectedConnection: webSocketService.getConnectionForSend() });
    expect(span).toHaveBeenCalledOnce();
    expect(inject).not.toHaveBeenCalled();
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ type: "voice_call_chat_prepare", payload });
    expect(Object.keys(payload).sort()).toEqual(["chat_id", "created_at", "encrypted_chat_key", "voice_call_bootstrap"]);
    expect(debug).toHaveBeenCalledWith("[WebSocketService] Sending message:", { type: "voice_call_chat_prepare" });
    expect(JSON.stringify(debug.mock.calls)).not.toContain("private-wrapped-key");
    service.ws = null;
  });

  // contract-test: supporting surface=gui.web assertions=video-call.privacy,chats.persistence.client-encrypted
  it.each([undefined, false, "true", true])("retains ordinary metadata tracing regardless of a bootstrap-like flag (%s)", async (flag) => {
    const service = webSocketService as unknown as { ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => callback());
    const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation((payload) => { payload._traceparent = "ordinary-metadata-trace"; });
    const payload = { chat_id: "chat", ...(flag !== undefined ? { voice_call_bootstrap: flag } : {}) };
    await webSocketService.sendMessage("encrypted_chat_metadata", payload);
    expect(inject).toHaveBeenCalledOnce();
    expect(JSON.parse(socket.send.mock.calls[0][0]).payload._traceparent).toBe("ordinary-metadata-trace");
    service.ws = null;
  });

  // contract-test: supporting surface=gui.web assertions=video-call.chat.transcripts,video-call.privacy
  it("sends only ciphertext and bounded trace metadata for call completion", async () => {
    const service = webSocketService as unknown as {
      ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null;
    };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    const span = vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => callback());
    const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation((payload) => {
      payload._traceparent = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01";
    });
    const payload = {
      request_id: "request-id", call_id: "call-id", chat_id: "chat-id",
      message_id: "message-id", role: "assistant", encrypted_content: "ciphertext",
      created_at: 1_700_000_000, revision: 1,
    };
    await webSocketService.sendMessage("call_message_completed", payload);
    expect(span).toHaveBeenCalledOnce();
    expect(inject).toHaveBeenCalledOnce();
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
      type: "call_message_completed", payload,
    });
    expect(payload).toHaveProperty("_traceparent", "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01");
    expect(payload).not.toHaveProperty("content");
    expect(payload).not.toHaveProperty("text");
    service.ws = null;
  });

  // contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission,chats.message.identity-idempotent,video-call.chat.metadata-generation,video-call.chat.metadata-lifecycle,video-call.privacy
  it.each(["chat_turn_preflight", "chat_turn_admit", "chat_turn_context_ready", "chat_turn_context_failed", "voice_metadata_request", "voice_metadata_commit"])(
    "keeps the sealed %s payload unchanged while tracing its send", async (type) => {
      const service = webSocketService as unknown as {
        ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null;
      };
      const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
      service.ws = socket;
      const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
      const span = vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => callback());
      const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation((payload) => {
        payload._traceparent = "unbound-test-trace";
      });
      const payload = { chat_id: "chat", turn_id: "turn", message_id: "message", request_id: "request" };
      const original = structuredClone(payload);
      await webSocketService.sendMessage(type, payload);
      expect(span).toHaveBeenCalledOnce();
      expect(inject).not.toHaveBeenCalled();
      expect(payload).toEqual(original);
      expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ type, payload: original });
      if (type.startsWith("voice_metadata_")) expect(debug).toHaveBeenCalledWith("[WebSocketService] Sending message:", { type });
      service.ws = null;
    },
  );

  // contract-test: direct surface=gui.web assertions=timeline-older-chats.privacy.nothing-kept
  it("sends the text of a timeline card unchanged and never writes it to the console", async () => {
    const service = webSocketService as unknown as { ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => callback());
    const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation(() => undefined);
    const payload = { request_id: "request", messages: [{ role: "user", content: "private words" }] };
    await webSocketService.sendMessage("timeline_card_get", payload);
    expect(inject).not.toHaveBeenCalled();
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({ type: "timeline_card_get", payload });
    expect(debug).toHaveBeenCalledWith("[WebSocketService] Sending message:", { type: "timeline_card_get" });
    expect(JSON.stringify(debug.mock.calls)).not.toContain("private words");
    service.ws = null;
  });

  // contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
  it.each([
    { purpose: "prepare", turn_id: null },
    { purpose: "send", turn_id: "b142d730-6f9e-4c1b-a812-67280e6a142c" },
  ])("keeps the $purpose personal snapshot schema unchanged while tracing its send", async ({ purpose, turn_id }) => {
    const service = webSocketService as unknown as {
      ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null;
    };
    let spanActive = false;
    const socket = { readyState: WebSocket.OPEN, send: vi.fn((_data: string) => {
      expect(spanActive).toBe(true);
    }) };
    service.ws = socket;
    const span = vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => {
      spanActive = true;
      try {
        return await callback();
      } finally {
        spanActive = false;
      }
    });
    const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation((payload) => {
      payload._traceparent = "unbound-test-trace";
    });
    const payload = {
      request_id: "e052d617-907e-45ba-b9bd-6471e865047a", purpose, turn_id,
    };
    const original = structuredClone(payload);
    try {
      await webSocketService.sendMessage("personal_send_context_snapshot", payload);
      expect(span).toHaveBeenCalledExactlyOnceWith("send.personal_send_context_snapshot", expect.any(Function));
      expect(inject).not.toHaveBeenCalled();
      expect(payload).toEqual(original);
      expect(socket.send).toHaveBeenCalledOnce();
      const message = JSON.parse(socket.send.mock.calls[0][0]);
      expect(message).toEqual({ type: "personal_send_context_snapshot", payload: original });
      expect(message.payload).not.toHaveProperty("_traceparent");
    } finally {
      service.ws = null;
    }
  });

  // contract-test: supporting surface=gui.web assertions=video-call.chat.call-events,video-call.lifecycle.recovery-and-billing
  it("keeps the exact six-key conditional call-cleanup payload unchanged while tracing its send", async () => {
    const service = webSocketService as unknown as {
      ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null;
    };
    let spanActive = false;
    const socket = { readyState: WebSocket.OPEN, send: vi.fn((_data: string) => {
      expect(spanActive).toBe(true);
    }) };
    service.ws = socket;
    const span = vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => {
      spanActive = true;
      try { return await callback(); } finally { spanActive = false; }
    });
    const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation(payload => {
      payload._traceparent = "unbound-test-trace";
    });
    const callId = "0123456789abcdef0123456789abcdef";
    const payload = {
      request_id: "e052d617-907e-45ba-b9bd-6471e865047a",
      chat_id: "a052d617-907e-45ba-b9bd-6471e865047a",
      cleanup_attempt_id: "b052d617-907e-45ba-b9bd-6471e865047a",
      call_id: callId, expected_messages_v: 2,
      lifecycle_message_ids: [`00000000-voice-call-${callId}-started`, `ffffffff-voice-call-${callId}-ended`],
    };
    const original = structuredClone(payload);
    try {
      await webSocketService.sendMessage("delete_empty_call_chat", payload, {
        expectedConnection: webSocketService.getConnectionForSend(),
      });
      expect(span).toHaveBeenCalledExactlyOnceWith("send.delete_empty_call_chat", expect.any(Function));
      expect(inject).not.toHaveBeenCalled();
      expect(payload).toEqual(original);
      expect(socket.send).toHaveBeenCalledOnce();
      const message = JSON.parse(socket.send.mock.calls[0][0]);
      expect(message).toEqual({ type: "delete_empty_call_chat", payload: original });
      expect(Object.keys(message.payload)).toHaveLength(6);
    } finally { service.ws = null; }
  });

  // contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent
  it("preserves distributed trace decoration for ordinary messages", async () => {
    const service = webSocketService as unknown as {
      ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null;
    };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => callback());
    const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation((payload) => {
      payload._traceparent = "ordinary-test-trace";
    });
    await webSocketService.sendMessage("ordinary_test_message", {});
    expect(inject).toHaveBeenCalledOnce();
    expect(JSON.parse(socket.send.mock.calls[0][0]).payload._traceparent).toBe("ordinary-test-trace");
    service.ws = null;
  });

  // contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent
  it("rejects instead of silently dropping a message when the socket changes during tracing", async () => {
    const service = webSocketService as unknown as {
      ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null;
    };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => {
      service.ws = null;
      return callback();
    });

    await expect(webSocketService.sendMessage("chat_turn_preflight", {})).rejects.toThrow(
      "WebSocket changed before message dispatch",
    );
    expect(socket.send).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent
  it("tags a send lost to a socket replacement and logs it as a warning, not an error", async () => {
    const service = webSocketService as unknown as {
      ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null;
    };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => {
      service.ws = null;
      return callback();
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const sent = webSocketService.sendMessage("chat_turn_preflight", {});
    await expect(sent).rejects.toSatisfy(isWebSocketConnectionChanged);
    expect(socket.send).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalledWith("[WebSocketService] Error sending message:", expect.anything());
    expect(warn).toHaveBeenCalledWith("[WebSocketService] Error sending message:", expect.anything());
  });

  // contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent
  it("tags a send whose pending connect is replaced by a forced reconnect", async () => {
    const service = webSocketService as unknown as { isConnected: () => boolean; connect: () => Promise<void> };
    vi.spyOn(service, "isConnected").mockReturnValue(false);
    vi.spyOn(service, "connect").mockRejectedValue(
      Object.assign(new Error("auth upgrade"), { code: WEBSOCKET_CONNECTION_CHANGED }),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(webSocketService.sendMessage("get_chat_model_preference", { chat_id: "c" })).rejects.toSatisfy(
      isWebSocketConnectionChanged,
    );
    expect(error).not.toHaveBeenCalled();
  });
});

describe("webSocketService socket-bound privacy receipts", () => {
  // contract-test: direct surface=gui.web assertions=video-call.chat.launch-and-provider,video-call.privacy,auth.session.isolation
  it("rejects a call bootstrap when another authenticated socket replaces its captured connection during tracing", async () => {
    const service = webSocketService as unknown as { ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null };
    const original = { readyState: WebSocket.OPEN, send: vi.fn() };
    const replacement = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = original;
    const expectedConnection = webSocketService.getConnectionForSend();
    let resume!: () => void;
    const traceGate = new Promise<void>((resolve) => { resume = resolve; });
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => { await traceGate; return callback(); });
    const inject = vi.spyOn(wsTracing, "injectTraceparent").mockImplementation((payload) => { payload._traceparent = "trace"; });
    const connect = vi.spyOn(webSocketService, "connect").mockResolvedValue();
    const payload = { chat_id: "old-owner-chat", encrypted_chat_key: "old-owner-wrapped-key", created_at: 1_700_000_000, voice_call_bootstrap: true };
    const sending = webSocketService.sendMessage("voice_call_chat_prepare", payload, { expectedConnection });
    const rejection = expect(sending).rejects.toMatchObject({ code: "websocket_receipt_connection_changed" });
    await vi.waitFor(() => expect(wsTracing.withActiveWsSpan).toHaveBeenCalledOnce());
    service.ws = replacement;
    resume();
    await rejection;
    expect(original.send).not.toHaveBeenCalled();
    expect(replacement.send).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    expect(inject).not.toHaveBeenCalled();
    service.ws = null;
  });

  // contract-test: direct surface=gui.web assertions=video-call.chat.launch-and-provider,video-call.privacy
  it("does not auto-connect a receipt-bound bootstrap when no authenticated connection is ready", async () => {
    const service = webSocketService as unknown as { ws: object | null };
    service.ws = null;
    const expectedConnection = webSocketService.getConnectionForSend();
    expect(expectedConnection).toBeNull();
    const connect = vi.spyOn(webSocketService, "connect").mockResolvedValue();
    await expect(webSocketService.sendMessage("voice_call_chat_prepare", {
      chat_id: "chat", encrypted_chat_key: "wrapped-key", created_at: 1_700_000_000, voice_call_bootstrap: true,
    }, { expectedConnection })).rejects.toMatchObject({ code: "websocket_receipt_connection_changed" });
    expect(connect).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.prepared-privacy,chats.message.identity-idempotent
  it("rejects a detached receipt before auto-connect or plaintext transmission", async () => {
    const service = webSocketService as unknown as { ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    const expectedConnection = webSocketService.getConnectionForSend();
    service.ws = null;
    const connect = vi.spyOn(webSocketService, "connect").mockResolvedValue();
    await expect(webSocketService.sendMessage("chat_turn_admit", { inference_request: { message: { content: "filtered user text" } } }, { expectedConnection }))
      .rejects.toMatchObject({ code: "websocket_receipt_connection_changed" });
    expect(connect).not.toHaveBeenCalled();
    expect(socket.send).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.prepared-privacy,chats.message.identity-idempotent
  it("rejects replacement by another open socket during the tracing await", async () => {
    const service = webSocketService as unknown as { ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null };
    const original = { readyState: WebSocket.OPEN, send: vi.fn() };
    const replacement = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = original;
    const expectedConnection = webSocketService.getConnectionForSend();
    let resume!: () => void;
    const traceGate = new Promise<void>(resolve => { resume = resolve; });
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => { await traceGate; return callback(); });
    const sending = webSocketService.sendMessage("chat_turn_admit", { privacy_receipt_id: "old-receipt", inference_request: { message: { content: "filtered user text" } } }, { expectedConnection });
    void sending.catch(() => {});
    await vi.waitFor(() => expect(wsTracing.withActiveWsSpan).toHaveBeenCalledOnce());
    service.ws = replacement;
    resume();
    await expect(sending).rejects.toMatchObject({ code: "websocket_receipt_connection_changed" });
    expect(original.send).not.toHaveBeenCalled();
    expect(replacement.send).not.toHaveBeenCalled();
    service.ws = null;
  });

  // contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.prepared-privacy,chats.message.identity-idempotent
  it("sends unchanged bytes only on the exact connection that issued the receipt", async () => {
    const service = webSocketService as unknown as { ws: { readyState: number; send: ReturnType<typeof vi.fn> } | null };
    const socket = { readyState: WebSocket.OPEN, send: vi.fn() };
    service.ws = socket;
    const expectedConnection = webSocketService.getConnectionForSend();
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => callback());
    const frame = { privacy_receipt_id: "current-receipt", turn_id: "retained-turn", inference_request: { message: { content: "filtered user text" } } };
    await webSocketService.sendMessage("chat_turn_admit", frame, { expectedConnection });
    expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "chat_turn_admit", payload: frame }));
    service.ws = null;
  });
});

describe("webSocketService connection preparation", () => {
  // contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
  it("waits for token refresh and socket open before sending a message", async () => {
    let finishRefresh!: () => void;
    const refreshPending = new Promise<boolean>((resolve) => {
      finishRefresh = () => resolve(true);
    });
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static readonly OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn(() => { this.readyState = 3; });
      constructor(readonly url: string) { sockets.push(this); }
      open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.spyOn(
      webSocketService as unknown as {
        refreshSessionForWebSocket: (reason: string) => Promise<boolean>;
      },
      "refreshSessionForWebSocket",
    ).mockImplementation(() => refreshPending);
    const service = webSocketService as unknown as { reconnectAttempts: number };
    service.reconnectAttempts = 1;
    authStore.set({ isAuthenticated: true, isInitialized: true });

    let sent = false;
    const sending = webSocketService.sendMessage("chat_turn_preflight", {}).then(() => {
      sent = true;
    });
    await Promise.resolve();
    expect(sent).toBe(false);
    expect(sockets).toHaveLength(0);

    finishRefresh();
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    const connectionUrl = new URL(sockets[0].url);
    expect(connectionUrl.pathname).toBe('/v1/ws');
    expect(connectionUrl.searchParams.get('empty_call_cleanup_guard')).toBe('1');
    expect(sent).toBe(false);
    sockets[0].open();
    await sending;
    expect(sockets[0].send).toHaveBeenCalledWith(
      expect.stringContaining('"type":"chat_turn_preflight"'),
    );

    authStore.set({ isAuthenticated: false, isInitialized: true });
    webSocketService.disconnect();
    vi.unstubAllGlobals();
  });
});


describe("webSocketService acknowledged no-op results", () => {
  // contract-test: supporting surface=gui.web assertions=workflows.chat.metadata-warmup
  it("accepts the metadata warm-up result without a missing-handler warning", async () => {
    const sockets: Array<{ onmessage: ((event: MessageEvent) => void) | null; open: () => void }> = [];
    class FakeSocket {
      static readonly OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn(() => { this.readyState = 3; });
      constructor(readonly url: string) { sockets.push(this); }
      open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.spyOn(
      webSocketService as unknown as { refreshSessionForWebSocket: (reason: string) => Promise<boolean> },
      "refreshSessionForWebSocket",
    ).mockResolvedValue(true);
    authStore.set({ isAuthenticated: true, isInitialized: true });
    const sending = webSocketService.sendMessage("chat_metadata_warmup", {});
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].open();
    await sending;

    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const status of ["accepted", "warm"]) {
      sockets[0].onmessage?.({
        data: JSON.stringify({ type: "chat_metadata_warmup_result", payload: { status } }),
      } as MessageEvent);
    }
    expect(consoleWarn).not.toHaveBeenCalledWith(
      expect.stringContaining("No handlers found"),
      expect.anything(),
    );

    authStore.set({ isAuthenticated: false, isInitialized: true });
    webSocketService.disconnect();
    vi.unstubAllGlobals();
  });
});

describe("webSocketService handlers that take themselves off", () => {
  // contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
  it("still calls the handler after one that took itself off", async () => {
    const sockets: Array<{ onmessage: ((event: MessageEvent) => void) | null; open: () => void }> = [];
    class FakeSocket {
      static readonly OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn(() => { this.readyState = 3; });
      constructor(readonly url: string) { sockets.push(this); }
      open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.spyOn(
      webSocketService as unknown as { refreshSessionForWebSocket: (reason: string) => Promise<boolean> },
      "refreshSessionForWebSocket",
    ).mockResolvedValue(true);
    authStore.set({ isAuthenticated: true, isInitialized: true });
    const sending = webSocketService.sendMessage("chat_turn_admit", {});
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].open();
    await sending;

    // The waiter of the cut connection and the waiter of the repeat hear the same acknowledgement.
    const TYPE = "chat_turn_preflight_ack";
    const removed = vi.fn();
    const first = vi.fn(() => {
      webSocketService.off(TYPE, first);
      webSocketService.off(TYPE, removed);
    });
    const second = vi.fn();
    webSocketService.on(TYPE, first);
    webSocketService.on(TYPE, second);
    webSocketService.on(TYPE, removed);
    sockets[0].onmessage?.({ data: JSON.stringify({ type: TYPE, payload: { turn_id: "turn" } }) } as MessageEvent);
    await vi.waitFor(() => expect(second).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(first).toHaveBeenCalledTimes(1);
    expect(removed).not.toHaveBeenCalled();

    webSocketService.off(TYPE, second);
    authStore.set({ isAuthenticated: false, isInitialized: true });
    webSocketService.disconnect();
    vi.unstubAllGlobals();
  });
});

describe("request-owned embed errors", () => {
  const defaultError = () => (webSocketService as unknown as {
    messageHandlers: Map<string, Array<(payload: unknown) => void>>;
  }).messageHandlers.get("error")![0];

  // contract-test: direct surface=gui.web assertions=storage.background.complete-sealed-recovery,chats.persistence.client-encrypted
  it("leaves a correlated embed error with its live owner and shows unmatched errors", () => {
    const toast = vi.spyOn(notificationStore, "error").mockImplementation(() => "toast");
    const release = webSocketService.ownEmbedProtocolRequest("embed-request", vi.fn());
    const response = { request_id: "embed-request", code: "embed_revision_conflict", message: "Revision changed." };
    defaultError()(response);
    expect(toast).not.toHaveBeenCalled();
    defaultError()({ ...response, request_id: "unmatched-request" });
    expect(toast).toHaveBeenCalledTimes(1);
    release();
    defaultError()(response);
    expect(toast).toHaveBeenCalledTimes(2);
  });

  // contract-test: supporting surface=gui.web assertions=chats.persistence.client-encrypted
  it("treats a refused embed read as a missing embed, not a Server error notice (JP9NV)", () => {
    const toast = vi.spyOn(notificationStore, "error").mockImplementation(() => "toast");
    defaultError()({ message: "Embed not found", status: 404, code: "embed_not_found", embed_id: "embed-1" });
    expect(toast).not.toHaveBeenCalled();
    defaultError()({ message: "Failed to load embed" });
    expect(toast).toHaveBeenCalledOnce();
  });

  // contract-test: supporting surface=gui.web assertions=chats.persistence.client-encrypted
  it("does not hide unrelated protocol errors carrying an owned request id", () => {
    const toast = vi.spyOn(notificationStore, "error").mockImplementation(() => "toast");
    const release = webSocketService.ownEmbedProtocolRequest("embed-request", vi.fn());
    defaultError()({ request_id: "embed-request", code: "other_error", message: "Unexpected failure." });
    release();
    expect(toast).toHaveBeenCalledOnce();
  });
});

describe("turn-owned errors", () => {
  const defaultError = () => (webSocketService as unknown as {
    messageHandlers: Map<string, Array<(payload: unknown) => void>>;
  }).messageHandlers.get("error")![0];

  // contract-test: supporting surface=gui.web assertions=video-call.audio.complete-turn-admission
  it("keeps a voice turn's rejected preflight out of the Server error notice while the call owns it", () => {
    const toast = vi.spyOn(notificationStore, "error").mockImplementation(() => "toast");
    const rejection = { code: "version_conflict", message: "Encrypted chat preflight was rejected.", turn_id: "turn-1" };
    const release = webSocketService.ownTurnErrors("turn-1");
    defaultError()(rejection);
    expect(toast).not.toHaveBeenCalled();
    defaultError()({ ...rejection, turn_id: "turn-2" });
    expect(toast).toHaveBeenCalledTimes(1);
    release();
    release();
    defaultError()(rejection);
    expect(toast).toHaveBeenCalledTimes(2);
  });
});

describe("webSocketService console lines about a sent frame", () => {
  // contract-test: supporting surface=gui.web assertions=issue-reporting.logs.role-aware-forwarding
  it("names the type of a sent message and never its words", async () => {
    const lines: unknown[][] = [];
    for (const level of ["debug", "info", "log", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args));
    const service = webSocketService as unknown as { ws: unknown };
    const before = service.ws;
    const send = vi.fn();
    service.ws = { readyState: WebSocket.OPEN, send };
    try {
      await webSocketService.sendMessage("chat_message_added", {
        chat_id: "chat-1",
        message: { content: "my very own words" },
      });
    } finally {
      service.ws = before;
    }
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toContain("my very own words");
    const said = JSON.stringify(lines);
    expect(said).toContain("chat_message_added");
    expect(said).not.toContain("my very own words");
  });
});

describe("webSocketService refused Incognito question", () => {
  let unregister: () => void;
  beforeAll(() => { unregister = registerVectorBackedWsUnit(); });
  afterAll(() => unregister());

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.refused-session
  it("leaves again, the same one, on a new connection and without a notice", async () => {
    for (const level of ["debug", "info", "log", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation(() => undefined);
    vi.spyOn(wsTracing, "withActiveWsSpan").mockImplementation(async (_name, callback) => callback());
    const notice = vi.spyOn(notificationStore, "error");
    const service = webSocketService as unknown as {
      ws: unknown;
      messageHandlers: Map<string, Array<(payload: unknown) => void>>;
    };
    const before = service.ws;
    const first = { readyState: WebSocket.OPEN, send: vi.fn() };
    const second = { readyState: WebSocket.OPEN, send: vi.fn() };
    const renew = vi.spyOn(webSocketService, "forceReconnect").mockImplementation(() => void (service.ws = second));
    service.ws = first;
    try {
      await webSocketService.sendMessage("chat_message_added", {
        chat_id: "chat-1", is_incognito: true, message: { message_id: "m1", content: "words" },
      });
      expect(first.send).toHaveBeenCalledTimes(1);
      service.messageHandlers.get("error")?.[0]?.({
        code: "volatile_live_session_required", message_id: "m1", message: "refused",
      });
      await vi.waitFor(() => expect(second.send).toHaveBeenCalledTimes(1));
      expect(JSON.parse(second.send.mock.calls[0][0]).payload.message.message_id).toBe("m1");
      expect(renew).toHaveBeenCalledTimes(1);
      expect(notice).not.toHaveBeenCalled();
    } finally {
      webSocketService["incognitoRetry"].drop();
      service.ws = before;
    }
  });
});
