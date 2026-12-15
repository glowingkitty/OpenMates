import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../../types/chat";

const rustPolicy = vi.hoisted(() => ({
  rustFindContentDuplicate: vi.fn(async () => null),
  rustSaveDecision: vi.fn(),
  rustShouldUpdateMessage: vi.fn(),
}));
vi.mock("../../rustCore/persist/rustMessageRowPolicy", () => rustPolicy);
vi.mock("../../encryption/ChatKeyManager", () => ({
  chatKeyManager: { acquireCriticalOp: () => {}, releaseCriticalOp: () => {} },
}));

import { saveMessage } from "../messageOperations";

function db() {
  const getAll = vi.fn(() => {
    const request: { result: Message[]; onsuccess: null | (() => void) } = { result: [], onsuccess: null };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  });
  const get = vi.fn(() => {
    const request: { result: undefined; onsuccess: null | (() => void) } = { result: undefined, onsuccess: null };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  });
  const storePut = vi.fn(() => ({ onsuccess: null, onerror: null }));
  const store = { get, index: () => ({ getAll }), put: storePut };
  const tx = { objectStore: () => store, oncomplete: null, onerror: null, onabort: null };
  return {
    getAll,
    storePut,
    instance: {
      init: vi.fn(async () => {}),
      getTransaction: vi.fn(async () => tx),
      encryptMessageFields: vi.fn(async (m: Message) => m),
      decryptMessageFields: vi.fn(async (m: Message) => m),
    },
  };
}

const base = { chat_id: "chat-1", created_at: 1, status: "sending", content: "hi" } as const;

describe("saveMessage duplicate scan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("IDBKeyRange", { bound: (...range: unknown[]) => range });
  });

  // contract-test: supporting surface=gui.web assertions=chat-queued-followups.admission.synced
  it("does not load the whole chat for a fresh user message id", async () => {
    const { instance, getAll, storePut } = db();
    void saveMessage(instance as never, { ...base, message_id: "m-new", role: "user" } as Message).catch(() => {});
    await vi.waitFor(() => expect(storePut).toHaveBeenCalled());
    expect(getAll).not.toHaveBeenCalled();
    expect(rustPolicy.rustFindContentDuplicate).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=chat-queued-followups.admission.synced
  it("still scans the chat for a fresh assistant message id", async () => {
    const { instance, getAll } = db();
    void saveMessage(instance as never, { ...base, message_id: "m-ai", role: "assistant" } as Message).catch(() => {});
    await vi.waitFor(() => expect(getAll).toHaveBeenCalledTimes(1));
  });
});
