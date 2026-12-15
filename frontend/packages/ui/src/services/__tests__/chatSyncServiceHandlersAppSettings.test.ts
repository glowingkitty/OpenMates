// frontend/packages/ui/src/services/__tests__/chatSyncServiceHandlersAppSettings.test.ts
// Regression coverage for app-settings-adjacent WebSocket handlers.
// These tests focus on pending AI response recovery after a browser leaves while
// streaming, where reconnect delivery must replace stale local assistant rows.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSynchronizationService } from "../chatSyncService";

const mocks = vi.hoisted(() => ({
  workspace: { identity: 'owner-a' as string | null },
  memoryStore: { loadEntries: vi.fn(async () => undefined) },
  chatDB: {
    storeAppSettingsMemoriesEntries: vi.fn(),
    getMessage: vi.fn(),
    getMessagesForChat: vi.fn(),
    getAppSettingsMemoriesEntriesByAppAndType: vi.fn(),
    getChat: vi.fn(),
    getRawChat: vi.fn(),
    replaceMessageById: vi.fn(),
    saveMessage: vi.fn(),
    updateChat: vi.fn(),
    getEncryptedFields: vi.fn(),
  },
  privateMemories: { decrypt: vi.fn(), send: vi.fn() },
  memoryPrivacy: { anonymize: vi.fn() },
  permission: { request: null as null | Record<string, unknown> },
  localMemories: { load: vi.fn() },
  chatKeyManager: {
    createAndPersistKeyLocked: vi.fn(),
    getKey: vi.fn(),
    getKeySync: vi.fn(),
    injectKey: vi.fn(),
    onKeyReady: vi.fn(() => () => undefined),
  },
  userDB: {
    getUserProfile: vi.fn(),
  },
  notificationStore: {
    addNotificationWithOptions: vi.fn(),
    addNotification: vi.fn(),
    chatMessage: vi.fn(),
  },
  activeChatStore: {
    get: vi.fn(() => "chat-1"),
  },
  unreadMessagesStore: {
    incrementUnread: vi.fn(),
  },
  aiTypingStore: {
    clearTyping: vi.fn(),
    clearTypingForChat: vi.fn(),
  },
  ensureChatKeySafeForWrite: vi.fn(),
  encryptWithChatKey: vi.fn(),
  markDeviceReceivedFreeTestingCreditsFromNotification: vi.fn(),
  dispatchEmbedFullscreen: vi.fn(),
  webSocketService: {
    addEventListener: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    sendMessage: vi.fn(),
    getConnectionForSend: vi.fn(),
  },
  deriveChatCompletionRecoveryKeypair: vi.fn(),
  openChatCompletionRecoveryEnvelope: vi.fn(),
  openRecoveryOutputEnvelope: vi.fn(),
}));

vi.mock("../encryption/MetadataEncryptor", () => ({ decryptWithMasterKey: mocks.privateMemories.decrypt }));
vi.mock("../rustCore/memory/memoryPrivacy", () => ({ anonymizeMemoryEntries: mocks.memoryPrivacy.anonymize }));
vi.mock("../workspaceQueryCache", () => ({ getWorkspaceCacheIdentity: () => mocks.workspace.identity }));
vi.mock("../chatSyncServiceSenders", () => ({ sendAppSettingsMemoriesConfirmedImpl: mocks.privateMemories.send }));
vi.mock("../../stores/appSettingsMemoriesPermissionStore", () => ({ appSettingsMemoriesPermissionStore: {
  subscribe: (run: (value: unknown) => void) => { run({ currentRequest: mocks.permission.request }); return () => {}; },
  clear: vi.fn(),
} }));
vi.mock("../memoryDocumentRequest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../memoryDocumentRequest")>()),
  loadLocalMemoryDocuments: mocks.localMemories.load,
}));
vi.mock("../embedStore", () => ({ embedStore: { get: vi.fn() } }));
vi.mock("../db", () => ({ chatDB: mocks.chatDB }));
vi.mock("../encryption/ChatKeyManager", () => ({
  chatKeyManager: mocks.chatKeyManager,
}));
vi.mock("../userDB", () => ({ userDB: mocks.userDB }));
vi.mock("../../stores/notificationStore", () => ({
  notificationStore: mocks.notificationStore,
}));
vi.mock("../../stores/activeChatStore", () => ({
  activeChatStore: mocks.activeChatStore,
}));
vi.mock("../../stores/unreadMessagesStore", () => ({
  unreadMessagesStore: mocks.unreadMessagesStore,
}));
vi.mock("../../stores/aiTypingStore", () => ({
  aiTypingStore: mocks.aiTypingStore,
}));
vi.mock("../chatKeyWriteGuard", () => ({
  ensureChatKeySafeForWrite: mocks.ensureChatKeySafeForWrite,
}));
vi.mock("../embedFullscreenController", () => ({
  dispatchEmbedFullscreen: mocks.dispatchEmbedFullscreen,
}));
vi.mock("../encryption/MessageEncryptor", () => ({
  encryptWithChatKey: mocks.encryptWithChatKey,
}));
vi.mock("../websocketService", () => ({
  webSocketService: mocks.webSocketService,
}));
vi.mock("../../utils/chatCompletionRecovery", () => ({
  deriveChatCompletionRecoveryKeypair: mocks.deriveChatCompletionRecoveryKeypair,
  openChatCompletionRecoveryEnvelope: mocks.openChatCompletionRecoveryEnvelope,
  openRecoveryOutputEnvelope: mocks.openRecoveryOutputEnvelope,
}));
vi.mock("../../i18n/translations", () => ({
  text: vi.fn((key: string) => key),
}));
vi.mock("../../stores/serverStatusStore", () => ({
  markDeviceReceivedFreeTestingCreditsFromNotification:
    mocks.markDeviceReceivedFreeTestingCreditsFromNotification,
}));

function resetHoistedMocks(): void {
  for (const group of Object.values(mocks)) {
    for (const value of Object.values(group)) {
      if (typeof value === "function" && "mockReset" in value) {
        (value as { mockReset: () => void }).mockReset();
      }
    }
  }

  mocks.memoryPrivacy.anonymize.mockImplementation(async (_chatId: string, entries: unknown[]) => ({ entries, addedMappings: [] }));
  mocks.activeChatStore.get.mockReturnValue("chat-1");
  mocks.chatKeyManager.onKeyReady.mockReturnValue(() => undefined);
  mocks.webSocketService.on.mockImplementation(() => undefined);
  mocks.webSocketService.off.mockImplementation(() => undefined);
  mocks.webSocketService.sendMessage.mockResolvedValue(undefined);
  mocks.webSocketService.getConnectionForSend.mockReturnValue(Object.freeze({}));
}

import {
  saveAppSettingsMemoriesRequestMessage,
  registerMemoryPermissionResponseTransport,
  handlePermissionDialogConfirm,
  handleRequestAppSettingsMemoriesImpl,
  handlePermissionDialogExclude,
  removePendingPermissionRequest,
  handleWorkflowChatDeliveriesAvailableImpl,
  handleWorkflowChatDeliveryClaimedImpl,
  handleWorkflowChatDeliveryAcknowledgedImpl,
  notifyCommittedWorkflowDelivery,
  handlePendingAIResponseImpl,
  handleNewSystemMessageImpl,
  handleAppSettingsMemoriesSyncReadyImpl,
} from "../chatSyncServiceHandlersAppSettings";
import {
  handleRecoveryJobsAvailableImpl, handleRecoveryOutputsAvailableImpl, resetRecoveryLifecycleImpl,
} from "../chatSyncServiceHandlersRecovery";
import { clearRecoveryFinalTimestamps, recordRecoveryFinalTimestamp } from "../recoveryAssistantTimestamp";
import { claimChatMessageNotification } from "../chatMessageNotificationReceipt";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('app memories sync no-op proof', () => {
  beforeEach(() => { resetHoistedMocks(); mocks.workspace.identity = 'owner-a'; mocks.memoryStore.loadEntries.mockResolvedValue(undefined); });

  // contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.prepared-privacy
  it.each([
    [{ applied: 0, complete: true }, true],
    [{ applied: 1, complete: true }, false],
    [{ applied: 0, complete: false }, false],
    [undefined, false],
  ])('announces no-op only from the committed complete merge outcome %j', async (outcome, expected) => {
    mocks.chatDB.storeAppSettingsMemoriesEntries.mockResolvedValue(outcome);
    const event = vi.fn();
    window.addEventListener('appSettingsMemoriesSyncReady', event);
    try {
      await handleAppSettingsMemoriesSyncReadyImpl({} as ChatSynchronizationService, { entries: [], entry_count: 0 });
      expect(event).toHaveBeenCalledOnce();
      expect(event.mock.calls[0][0].detail.privacy_snapshot_unchanged).toBe(expected);
    } finally { window.removeEventListener('appSettingsMemoriesSyncReady', event); }
  });

  // contract-test: supporting surface=gui.web assertions=ai-model-routing.preprocessing.prepared-privacy
  it.each(['owner', 'deletion'])('does not certify a no-op across %s uncertainty', async uncertainty => {
    mocks.chatDB.storeAppSettingsMemoriesEntries.mockImplementation(async () => {
      if (uncertainty === 'owner') mocks.workspace.identity = 'owner-b';
      return { applied: 0, complete: true };
    });
    const event = vi.fn();
    window.addEventListener('appSettingsMemoriesSyncReady', event);
    try {
      const payload = { entries: [], entry_count: 0, ...(uncertainty === 'deletion' ? { deleted_ids: ['removed'] } : {}) };
      await handleAppSettingsMemoriesSyncReadyImpl({} as ChatSynchronizationService, payload);
      expect(event.mock.calls[0][0].detail.privacy_snapshot_unchanged).toBe(false);
    } finally { window.removeEventListener('appSettingsMemoriesSyncReady', event); }
  });
});

describe("handleWorkflowChatDeliveriesAvailableImpl", () => {
  beforeEach(() => {
    resetHoistedMocks();
  });

  // contract-test: direct surface=gui.web assertions=workflows.chat-delivery.claim-fenced
  it("claims only pending workflow chat deliveries", async () => {
    vi.useFakeTimers();
    await handleWorkflowChatDeliveriesAvailableImpl({
      deliveries: [
        {
          delivery_id: "pending-delivery",
          chat_id: "chat-1",
          message_id: "message-1",
          status: "delivery_pending",
          encrypted_payload: "vault-ciphertext",
          created_at: 100,
          expires_at: 200,
          claim_generation: 0,
        },
        {
          delivery_id: "claimed-delivery",
          chat_id: "chat-2",
          message_id: "message-2",
          status: "claimed",
          encrypted_payload: "vault-ciphertext",
          created_at: 100,
          expires_at: 200,
          claim_generation: 1,
          claim_expires_at: Math.floor(Date.now() / 1000) + 60,
        },
        {
          delivery_id: "persisted-delivery",
          chat_id: "chat-3",
          message_id: "message-3",
          status: "persisted",
          encrypted_payload: "vault-ciphertext",
          created_at: 100,
          expires_at: 200,
          claim_generation: 1,
        },
      ],
    });

    expect(mocks.webSocketService.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.webSocketService.sendMessage).toHaveBeenCalledWith(
      "workflow_chat_delivery_claim",
      {
        delivery_id: "pending-delivery",
        request_id: "workflow-delivery-pending-delivery",
      },
    );
  });
});

describe("run-linked workflow destination key persistence", () => {
  const payload = {
    workflow_id: "workflow-1", run_id: "run-1", delivery_id: "delivery-1",
    chat_id: "new-workflow-chat", message_id: "message-1", title: "Private report",
    message: "Private result", status: "claimed", existing_chat: null,
    encrypted_payload: "vault-ciphertext", created_at: 100, expires_at: 500,
    claim_generation: 1, claim_token: "claim-token", claim_issued_at: 100,
    claim_expires_at: 160,
  };
  beforeEach(() => { resetHoistedMocks(); });

  // contract-test: supporting surface=gui.web assertions=workflows.chat-delivery.sync-projection
  it("notifies the claiming device once for a persisted background message and preserves the chat target", () => {
    const notification = { ...payload, delivery_id: "notification-delivery-1", message: "Result ready\n\n[View workflow run](/workflows#workflow-id=1)" };
    notifyCommittedWorkflowDelivery(notification);
    notifyCommittedWorkflowDelivery(notification);
    expect(mocks.notificationStore.chatMessage).toHaveBeenCalledTimes(1);
    expect(mocks.notificationStore.chatMessage).toHaveBeenCalledWith(
      "new-workflow-chat", "Private report", "Result ready", undefined, "openmates_official",
    );
  });

  // contract-test: supporting surface=gui.web assertions=notifications.workflow-run.chat-target
  it("deduplicates by message across delivery attempts and allows another Send message", () => {
    const first = { ...payload, message_id: "per-message-first", delivery_id: "first-attempt" };
    notifyCommittedWorkflowDelivery(first);
    notifyCommittedWorkflowDelivery({ ...first, delivery_id: "replayed-attempt" });
    notifyCommittedWorkflowDelivery({ ...first, message_id: "per-message-second", delivery_id: "second-send" });
    expect(mocks.notificationStore.chatMessage).toHaveBeenCalledTimes(2);
  });

  // contract-test: supporting surface=gui.web assertions=workflows.chat-delivery.sync-projection
  it("does not notify when the delivered chat is already visible", () => {
    window.location.hash = "chat-id=new-workflow-chat";
    try {
      notifyCommittedWorkflowDelivery({ ...payload, message_id: "notification-message-2", delivery_id: "notification-delivery-2" });
      expect(mocks.notificationStore.chatMessage).not.toHaveBeenCalled();
    } finally {
      window.location.hash = "";
    }
  });

  // contract-test: supporting surface=gui.web assertions=workflows.chat-delivery.sync-projection
  it("does not create a new-message notification from ACK reconnect recovery", () => {
    const acknowledged = { ...payload, delivery_id: "notification-delivery-3", status: "acknowledged" };
    handleWorkflowChatDeliveryAcknowledgedImpl(acknowledged);
    handleWorkflowChatDeliveryAcknowledgedImpl(acknowledged);
    expect(mocks.notificationStore.chatMessage).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=notifications.workflow-run.chat-target,workflows.chat-delivery.sync-projection
  it("recovers committed ciphertext after a claimant crash without another notification", async () => {
    const service = { dispatchEvent: vi.fn(), hydrateSidebarChats: vi.fn(async () => undefined),
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn(async () => undefined) };
    await handleWorkflowChatDeliveryClaimedImpl(service as unknown as ChatSynchronizationService,
      { ...payload, client_persisted: true });
    expect(service.hydrateSidebarChats).toHaveBeenCalledWith([payload.chat_id]);
    expect(service.requestChatContentBatch_FOR_HANDLERS_ONLY).toHaveBeenCalledWith([payload.chat_id]);
    expect(mocks.chatKeyManager.createAndPersistKeyLocked).not.toHaveBeenCalled();
    expect(mocks.notificationStore.chatMessage).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=workflows.chat-delivery.client-encrypted,workflows.chat-delivery.key-recovery
  it("establishes a local shell so the existing key persister runs before the encryption guard", async () => {
    let localChat: Record<string, unknown> | null = null;
    const writes: Record<string, unknown>[] = [];
    const rawKey = new Uint8Array(32).fill(7);
    const order: string[] = [];
    mocks.chatDB.getChat.mockImplementation(async () => localChat);
    mocks.chatDB.updateChat.mockImplementation(async chat => {
      localChat = { ...localChat, ...chat };
      writes.push({ ...chat });
      order.push("shell");
    });
    // Mirror the production persister: absent chat rows do not persist wrappers.
    mocks.chatKeyManager.createAndPersistKeyLocked.mockImplementation(async () => {
      if (localChat) localChat.encrypted_chat_key = "master-wrapped-chat-key";
      order.push("key");
      return { chatKey: rawKey, encryptedChatKey: "master-wrapped-chat-key" };
    });
    mocks.ensureChatKeySafeForWrite.mockImplementation(async () => {
      order.push("guard");
      return localChat?.encrypted_chat_key === "master-wrapped-chat-key";
    });
    mocks.encryptWithChatKey.mockImplementation(async () => {
      order.push("encrypt");
      throw new Error("synthetic encryption stop");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    await handleWorkflowChatDeliveryClaimedImpl({ dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService, payload);
    expect(order).toEqual(["shell", "key", "guard", "encrypt"]);
    expect(writes[0]).toEqual({ chat_id: payload.chat_id, created_at: 100, updated_at: 100, messages_v: 0, title_v: 0, last_edited_overall_timestamp: 100, unread_count: 0 });
    expect(mocks.ensureChatKeySafeForWrite).toHaveBeenCalledWith(payload.chat_id, rawKey, "workflow delivery");
    expect(mocks.webSocketService.sendMessage).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=workflows.chat-delivery.client-encrypted,workflows.chat-delivery.claim-fenced
  it("keeps the write guard mandatory and never encrypts or acknowledges after its refusal", async () => {
    mocks.chatDB.getChat.mockResolvedValue(null);
    mocks.chatDB.updateChat.mockResolvedValue(undefined);
    mocks.chatKeyManager.createAndPersistKeyLocked.mockResolvedValue({ chatKey: new Uint8Array(32), encryptedChatKey: "wrapped" });
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(false);
    mocks.encryptWithChatKey.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await handleWorkflowChatDeliveryClaimedImpl({ dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService, payload);
    expect(mocks.ensureChatKeySafeForWrite).toHaveBeenCalled();
    expect(mocks.encryptWithChatKey).not.toHaveBeenCalled();
    expect(mocks.webSocketService.sendMessage).not.toHaveBeenCalled();
  });
});

describe("handlePendingAIResponseImpl", () => {
  beforeEach(() => {
    resetHoistedMocks();
    mocks.chatDB.getChat.mockResolvedValue({
      chat_id: "chat-1",
      messages_v: 1,
      last_edited_overall_timestamp: 100,
    });
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.chatDB.replaceMessageById.mockResolvedValue(true);
    mocks.chatDB.saveMessage.mockResolvedValue(undefined);
    mocks.chatDB.updateChat.mockResolvedValue(undefined);
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content",
      encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category",
      encrypted_model_name: "encrypted-model",
    });
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
  });

  // contract-test: direct surface=gui.web assertions=chats.completion.pending-delivery,chats.local-state.precedence,chats.message.identity-idempotent
  it("replaces a stale streaming assistant row with the completed pending response", async () => {
    mocks.chatDB.getMessage.mockResolvedValue({
      message_id: "assistant-1",
      chat_id: "chat-1",
      role: "assistant",
      status: "streaming",
      content: "partial",
      created_at: 100,
    });
    const service = {
      dispatchEvent: vi.fn(),
      sendCompletedAIResponse: vi.fn(),
    } as unknown as ChatSynchronizationService;

    await handlePendingAIResponseImpl(service, {
      type: "ai_response",
      chat_id: "chat-1",
      message_id: "assistant-1",
      content: "partial completed response",
      user_id: "user-1",
      fired_at: 200,
      model_name: "Gemini 3 Flash",
      category: "general_knowledge",
    });

    expect(mocks.chatDB.replaceMessageById).toHaveBeenCalledWith(
      expect.objectContaining({
        message_id: "assistant-1",
        content: "partial completed response",
        status: "synced",
      }),
      {
        allowedExistingStatuses: ["streaming", "processing", "synced", "delivered"],
        expectedExistingRole: "assistant",
      },
    );
    expect(mocks.chatDB.saveMessage).not.toHaveBeenCalled();
    expect(service.sendCompletedAIResponse).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: "assistant-1" }),
    );
    expect(service.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "chatUpdated" }),
    );
  });

  // contract-test: direct surface=gui.web assertions=chats.local-state.precedence
  it("does not replace waiting_for_user local state", async () => {
    mocks.chatDB.getMessage.mockResolvedValue({
      message_id: "assistant-1",
      chat_id: "chat-1",
      role: "assistant",
      status: "waiting_for_user",
      content: "Buy credits to continue",
      created_at: 100,
    });
    const service = {
      dispatchEvent: vi.fn(),
      sendCompletedAIResponse: vi.fn(),
    } as unknown as ChatSynchronizationService;

    await handlePendingAIResponseImpl(service, {
      type: "ai_response",
      chat_id: "chat-1",
      message_id: "assistant-1",
      content: "Completed response",
      user_id: "user-1",
      fired_at: 200,
    });

    expect(mocks.chatDB.replaceMessageById).not.toHaveBeenCalled();
    expect(mocks.chatDB.saveMessage).not.toHaveBeenCalled();
    expect(service.sendCompletedAIResponse).not.toHaveBeenCalled();
    expect(service.dispatchEvent).not.toHaveBeenCalled();
  });
});


describe("handleRecoveryJobsAvailableImpl", () => {
  beforeEach(() => {
    resetHoistedMocks();
    // Each fixture represents an independent account session and may reuse IDs.
    claimChatMessageNotification("independent-recovery-fixture", "fixture-chat", "fixture-message");
    clearRecoveryFinalTimestamps();
    for (const index of [1, 2]) recordRecoveryFinalTimestamp({
      chat_id: `chat-${index}`, message_id: `assistant-${index}`, user_message_id: `user-${index}`,
      recovery_job_id: `job-${index}`, recovery_turn_id: `turn-${index}`,
      recovery_protocol_version: 1, created_at: 1_700_000_001, is_final_chunk: true,
    });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperty(window, "setTimeout", {
      value: globalThis.setTimeout,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(window, "clearTimeout", {
      value: globalThis.clearTimeout,
      configurable: true,
      writable: true,
    });
    window.history.replaceState(null, "", "/");
  });

  // contract-test: direct surface=gui.web assertions=chats.completion.lease-fenced,chats.message.identity-idempotent
  it("treats already-terminal matching recovery claims as handled", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handlers = new Map<string, (payload: unknown) => void>();
    let claimRequestId: string | undefined;
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.set(type, handler);
    });
    mocks.webSocketService.off.mockImplementation((type: string) => {
      handlers.delete(type);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (
      type: string,
      payload: Record<string, unknown>,
    ) => {
      if (type === "recovery_job_claim") {
        claimRequestId = payload.request_id as string;
      }
    });
    mocks.chatDB.getChat.mockResolvedValue({
      chat_id: "chat-1",
      user_id: "user-1",
      messages_v: 2,
    });
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    const activeAITasks = new Map([["chat-1", { taskId: "assistant-1" }]]);
    const service = {
      activeAITasks,
      dispatchEvent: vi.fn(),
      hasCompletedInitialSync_FOR_HANDLERS_ONLY: true,
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn().mockResolvedValue(undefined),
    } as unknown as ChatSynchronizationService;

    const recovery = handleRecoveryJobsAvailableImpl(service, {
      jobs: [{
        job_id: "job-1",
        chat_id: "chat-1",
        turn_id: "turn-1",
        assistant_message_id: "assistant-1",
        chat_key_version: 1,
      }],
    });
    await vi.waitFor(() => {
      expect(claimRequestId).toEqual(expect.any(String));
    });
    handlers.get("recovery_job_claimed")?.({
      job_id: "job-1",
      request_id: claimRequestId,
      state: "TERMINAL",
      chat_id: "chat-1",
      turn_id: "turn-1",
      assistant_message_id: "assistant-1",
      chat_key_version: 1,
      committed_messages_v: 3,
    });
    await recovery;

    expect(mocks.webSocketService.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.webSocketService.sendMessage).toHaveBeenCalledWith(
      "recovery_job_claim",
      expect.objectContaining({ job_id: "job-1" }),
    );
    expect(service.requestChatContentBatch_FOR_HANDLERS_ONLY).toHaveBeenCalledTimes(2);
    expect(mocks.chatDB.getEncryptedFields).not.toHaveBeenCalled();
    expect(mocks.chatDB.saveMessage).not.toHaveBeenCalled();
    expect(mocks.aiTypingStore.clearTyping).toHaveBeenCalledWith("chat-1", "assistant-1");
    expect(activeAITasks.has("chat-1")).toBe(false);
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("[ChatSyncService:Recovery] Failed recovery job"),
      expect.anything(),
    );
    consoleError.mockRestore();
  });

  // contract-test: direct surface=gui.web assertions=chats.completion.recovery-takeover,chats.message.identity-idempotent
  it("persists an available recovery job even when the assistant row is locally synced", async () => {
    mocks.activeChatStore.get.mockReturnValue("chat-1");
    window.location.hash = "#chat-id=chat-2";
    const handlers = new Map<string, (payload: unknown) => void>();
    let claimRequestId: string | undefined;
    let persistRequestId: string | undefined;
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.set(type, handler);
    });
    mocks.webSocketService.off.mockImplementation((type: string) => {
      handlers.delete(type);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (
      type: string,
      payload: Record<string, unknown>,
    ) => {
      if (type === "recovery_job_claim") {
        claimRequestId = payload.request_id as string;
      }
      if (type === "recovery_job_persist") {
        persistRequestId = payload.request_id as string;
      }
    });
    mocks.chatDB.getMessage.mockResolvedValue({ status: "synced" });
    mocks.chatDB.getChat.mockResolvedValue({
      chat_id: "chat-1",
      user_id: "user-1",
      messages_v: 2,
    });
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.deriveChatCompletionRecoveryKeypair.mockResolvedValue({ privateKey: "private-key" });
    mocks.openChatCompletionRecoveryEnvelope.mockResolvedValue(
      new TextEncoder().encode(JSON.stringify({
        assistant_message_id: "assistant-1",
        category: "general",
        chat_id: "chat-1",
        content: "Recovered response",
        job_id: "job-1",
        key_version: 1,
        model_name: "model-1",
        turn_id: "turn-1",
      })),
    );
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content",
      encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category",
      encrypted_model_name: "encrypted-model",
    });
    const service = {
      dispatchEvent: vi.fn(),
      hasCompletedInitialSync_FOR_HANDLERS_ONLY: true,
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn().mockResolvedValue(undefined),
    } as unknown as ChatSynchronizationService;

    const recovery = handleRecoveryJobsAvailableImpl(service, {
      jobs: [{
        job_id: "job-1",
        chat_id: "chat-1",
        turn_id: "turn-1",
        assistant_message_id: "assistant-1",
        chat_key_version: 1,
      }],
    });
    await vi.waitFor(() => {
      expect(claimRequestId).toEqual(expect.any(String));
    });
    handlers.get("recovery_job_claimed")?.({
      job_id: "job-1",
      request_id: claimRequestId,
      state: "LEASED",
      lease_token: "lease-token",
      lease_generation: 2,
      sealed_payload: '{"v":1}',
      chat_id: "chat-1",
      turn_id: "turn-1",
      assistant_message_id: "assistant-1",
      chat_key_version: 1,
    });
    await vi.waitFor(() => {
      expect(persistRequestId).toEqual(expect.any(String));
    });
    handlers.get("recovery_job_persisted")?.({
      job_id: "job-1",
      request_id: persistRequestId,
      state: "TERMINAL",
      committed_messages_v: 3,
    });
    await recovery;

    expect(mocks.chatDB.getEncryptedFields).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: "assistant-1", content: "Recovered response" }),
      "chat-1",
    );
    expect(mocks.webSocketService.sendMessage).toHaveBeenCalledWith(
      "recovery_job_persist",
      expect.objectContaining({
        job_id: "job-1",
        lease_token: "lease-token",
        lease_generation: 2,
      }),
    );
    expect(mocks.chatDB.saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: "assistant-1", status: "synced" }),
    );
    expect(mocks.unreadMessagesStore.incrementUnread).toHaveBeenCalledExactlyOnceWith("chat-1", "assistant-1");
    expect(mocks.notificationStore.chatMessage).toHaveBeenCalledWith(
      "chat-1",
      "New message",
      "Recovered response",
      undefined,
      "general",
    );
  });

  // contract-test: direct surface=gui.web assertions=chats.sync.key-gated-recovery,chats.completion.recovery-takeover
  it("waits for the chat shell and key before claiming an early recovery job", async () => {
    vi.useFakeTimers();
    const handlers = new Map<string, (payload: unknown) => void>();
    let hydrated = false;
    let claimRequestId: string | undefined;
    let persistRequestId: string | undefined;
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.set(type, handler);
    });
    mocks.webSocketService.off.mockImplementation((type: string) => {
      handlers.delete(type);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (
      type: string,
      payload: Record<string, unknown>,
    ) => {
      if (type === "recovery_job_claim") {
        claimRequestId = payload.request_id as string;
      }
      if (type === "recovery_job_persist") {
        persistRequestId = payload.request_id as string;
      }
    });
    mocks.chatDB.getChat.mockImplementation(async () => (hydrated ? {
      chat_id: "chat-1",
      user_id: "user-1",
      messages_v: 2,
    } : undefined));
    mocks.chatKeyManager.getKey.mockImplementation(async () => (
      hydrated ? new Uint8Array([1, 2, 3]) : null
    ));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.deriveChatCompletionRecoveryKeypair.mockResolvedValue({ privateKey: "private-key" });
    mocks.openChatCompletionRecoveryEnvelope.mockResolvedValue(
      new TextEncoder().encode(JSON.stringify({
        assistant_message_id: "assistant-1",
        category: "general",
        chat_id: "chat-1",
        content: "Recovered response",
        job_id: "job-1",
        key_version: 1,
        model_name: "model-1",
        turn_id: "turn-1",
      })),
    );
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content",
      encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category",
      encrypted_model_name: "encrypted-model",
    });
    const service = {
      dispatchEvent: vi.fn(),
      hasCompletedInitialSync_FOR_HANDLERS_ONLY: true,
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn().mockResolvedValue(undefined),
    } as unknown as ChatSynchronizationService;

    const recovery = handleRecoveryJobsAvailableImpl(service, {
      jobs: [{
        job_id: "job-1",
        chat_id: "chat-1",
        turn_id: "turn-1",
        assistant_message_id: "assistant-1",
        chat_key_version: 1,
      }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(service.requestChatContentBatch_FOR_HANDLERS_ONLY).toHaveBeenCalledWith(["chat-1"]);
    expect(mocks.webSocketService.sendMessage).not.toHaveBeenCalledWith(
      "recovery_job_claim",
      expect.anything(),
    );

    hydrated = true;
    await vi.advanceTimersByTimeAsync(250);
    await vi.waitFor(() => {
      expect(claimRequestId).toEqual(expect.any(String));
    });
    handlers.get("recovery_job_claimed")?.({
      job_id: "job-1",
      request_id: claimRequestId,
      state: "LEASED",
      lease_token: "lease-token",
      lease_generation: 2,
      sealed_payload: '{"v":1}',
      chat_id: "chat-1",
      turn_id: "turn-1",
      assistant_message_id: "assistant-1",
      chat_key_version: 1,
    });
    await vi.waitFor(() => {
      expect(persistRequestId).toEqual(expect.any(String));
    });
    handlers.get("recovery_job_persisted")?.({
      job_id: "job-1",
      request_id: persistRequestId,
      state: "TERMINAL",
      committed_messages_v: 3,
    });
    await recovery;

    expect(mocks.chatDB.saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: "assistant-1", status: "synced" }),
    );
    expect(service.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "chatUpdated" }),
    );
  });

  // contract-test: direct surface=gui.web assertions=chats.sync.key-gated-recovery,chats.completion.recovery-takeover
  it("hydrates a missing local chat user id before claiming a keyed recovery job", async () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    let claimRequestId: string | undefined;
    let persistRequestId: string | undefined;
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.set(type, handler);
    });
    mocks.webSocketService.off.mockImplementation((type: string) => {
      handlers.delete(type);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (
      type: string,
      payload: Record<string, unknown>,
    ) => {
      if (type === "recovery_job_claim") {
        claimRequestId = payload.request_id as string;
      }
      if (type === "recovery_job_persist") {
        persistRequestId = payload.request_id as string;
      }
    });
    mocks.chatDB.getChat.mockResolvedValue({
      chat_id: "chat-1",
      title: "Background chat",
      messages_v: 2,
    });
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.userDB.getUserProfile.mockResolvedValue({ user_id: "user-1" });
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.deriveChatCompletionRecoveryKeypair.mockResolvedValue({ privateKey: "private-key" });
    mocks.openChatCompletionRecoveryEnvelope.mockResolvedValue(
      new TextEncoder().encode(JSON.stringify({
        assistant_message_id: "assistant-1",
        category: "general",
        chat_id: "chat-1",
        content: "Recovered response",
        job_id: "job-1",
        key_version: 1,
        model_name: "model-1",
        turn_id: "turn-1",
      })),
    );
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content",
      encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category",
      encrypted_model_name: "encrypted-model",
    });
    const service = {
      dispatchEvent: vi.fn(),
      hasCompletedInitialSync_FOR_HANDLERS_ONLY: true,
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn().mockResolvedValue(undefined),
    } as unknown as ChatSynchronizationService;

    const recovery = handleRecoveryJobsAvailableImpl(service, {
      jobs: [{
        job_id: "job-1",
        chat_id: "chat-1",
        turn_id: "turn-1",
        assistant_message_id: "assistant-1",
        chat_key_version: 1,
      }],
    });
    await vi.waitFor(() => {
      expect(claimRequestId).toEqual(expect.any(String));
    });
    handlers.get("recovery_job_claimed")?.({
      job_id: "job-1",
      request_id: claimRequestId,
      state: "LEASED",
      lease_token: "lease-token",
      lease_generation: 2,
      sealed_payload: '{"v":1}',
      chat_id: "chat-1",
      turn_id: "turn-1",
      assistant_message_id: "assistant-1",
      chat_key_version: 1,
    });
    await vi.waitFor(() => {
      expect(persistRequestId).toEqual(expect.any(String));
    });
    handlers.get("recovery_job_persisted")?.({
      job_id: "job-1",
      request_id: persistRequestId,
      state: "TERMINAL",
      committed_messages_v: 3,
    });
    await recovery;

    expect(mocks.chatDB.updateChat).toHaveBeenCalledWith(
      expect.objectContaining({ chat_id: "chat-1", user_id: "user-1" }),
    );
    expect(mocks.openChatCompletionRecoveryEnvelope).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ ownerId: "user-1" }),
    );
    expect(mocks.unreadMessagesStore.incrementUnread).toHaveBeenCalledExactlyOnceWith("chat-1", "assistant-1");
    expect(mocks.notificationStore.chatMessage).toHaveBeenCalledExactlyOnceWith(
      "chat-1",
      "Background chat",
      "Recovered response",
      undefined,
      "general",
    );
  });

  // contract-test: direct surface=gui.web assertions=chats.completion.lease-fenced,chats.completion.recovery-takeover
  it("does not let one pending recovery job block another available job", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handlers = new Map<string, Set<(payload: unknown) => void>>();
    const emit = (type: string, payload: unknown) => {
      for (const handler of Array.from(handlers.get(type) ?? [])) handler(payload);
    };
    const claimRequests: Record<string, string> = {};
    const persistRequests: Record<string, string> = {};
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      const set = handlers.get(type) ?? new Set();
      set.add(handler);
      handlers.set(type, set);
    });
    mocks.webSocketService.off.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.get(type)?.delete(handler);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (
      type: string,
      payload: Record<string, unknown>,
    ) => {
      if (type === "recovery_job_claim") {
        claimRequests[payload.job_id as string] = payload.request_id as string;
      }
      if (type === "recovery_job_persist") {
        persistRequests[payload.job_id as string] = payload.request_id as string;
      }
    });
    mocks.chatDB.getMessage.mockResolvedValue(undefined);
    mocks.chatDB.getChat.mockImplementation(async (chatId: string) => ({
      chat_id: chatId,
      user_id: "user-1",
      messages_v: 1,
    }));
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.deriveChatCompletionRecoveryKeypair.mockResolvedValue({ privateKey: "private-key" });
    mocks.openChatCompletionRecoveryEnvelope.mockResolvedValue(
      new TextEncoder().encode(JSON.stringify({
        assistant_message_id: "assistant-2",
        category: "general",
        chat_id: "chat-2",
        content: "Recovered response",
        job_id: "job-2",
        key_version: 1,
        model_name: "model-1",
        turn_id: "turn-2",
      })),
    );
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content",
      encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category",
      encrypted_model_name: "encrypted-model",
    });
    const service = {
      dispatchEvent: vi.fn(),
      hasCompletedInitialSync_FOR_HANDLERS_ONLY: true,
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn().mockResolvedValue(undefined),
    } as unknown as ChatSynchronizationService;

    const recovery = handleRecoveryJobsAvailableImpl(service, {
      jobs: [
        {
          job_id: "job-1",
          chat_id: "chat-1",
          turn_id: "turn-1",
          assistant_message_id: "assistant-1",
          chat_key_version: 1,
        },
        {
          job_id: "job-2",
          chat_id: "chat-2",
          turn_id: "turn-2",
          assistant_message_id: "assistant-2",
          chat_key_version: 1,
        },
      ],
    });
    await vi.waitFor(() => {
      expect(claimRequests["job-1"]).toEqual(expect.any(String));
      expect(claimRequests["job-2"]).toEqual(expect.any(String));
    });

    emit("recovery_job_claimed", {
      job_id: "job-2",
      request_id: claimRequests["job-2"],
      state: "LEASED",
      lease_token: "lease-token",
      lease_generation: 1,
      sealed_payload: '{"v":1}',
      chat_id: "chat-2",
      turn_id: "turn-2",
      assistant_message_id: "assistant-2",
      chat_key_version: 1,
    });
    await vi.waitFor(() => {
      expect(persistRequests["job-2"]).toEqual(expect.any(String));
    });
    emit("recovery_job_persisted", {
      job_id: "job-2",
      request_id: persistRequests["job-2"],
      state: "TERMINAL",
      committed_messages_v: 2,
    });
    await vi.waitFor(() => {
      expect(mocks.chatDB.saveMessage).toHaveBeenCalledWith(
        expect.objectContaining({ message_id: "assistant-2", chat_id: "chat-2" }),
      );
    });

    emit("error", {
      code: "recovery_job_not_found",
      job_id: "job-1",
      request_id: claimRequests["job-1"],
      message: "Unrelated stale job failed after the target job persisted.",
    });
    await recovery;
    expect(consoleError).not.toHaveBeenCalledWith(
      "[ChatSyncService:Recovery] Failed recovery job job-1:",
      expect.anything(),
    );
    expect(mocks.chatDB.saveMessage).toHaveBeenCalledTimes(1);
    expect(service.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "chatUpdated" }),
    );
  });

  // contract-test: direct surface=gui.web assertions=chats.sync.key-gated-recovery,chats.completion.lease-fenced
  it("keeps an early recovery job alive while cold boot initial sync completes", async () => {
    vi.useFakeTimers();
    const handlers = new Map<string, (payload: unknown) => void>();
    let claimRequestId: string | undefined;
    let persistRequestId: string | undefined;
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.set(type, handler);
    });
    mocks.webSocketService.off.mockImplementation((type: string) => {
      handlers.delete(type);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (
      type: string,
      payload: Record<string, unknown>,
    ) => {
      if (type === "recovery_job_claim") {
        claimRequestId = payload.request_id as string;
      }
      if (type === "recovery_job_persist") {
        persistRequestId = payload.request_id as string;
      }
    });
    mocks.chatDB.getMessage.mockResolvedValue(undefined);
    mocks.chatDB.getChat.mockResolvedValue({
      chat_id: "chat-1",
      user_id: "user-1",
      messages_v: 2,
    });
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.deriveChatCompletionRecoveryKeypair.mockResolvedValue({ privateKey: "private-key" });
    mocks.openChatCompletionRecoveryEnvelope.mockResolvedValue(
      new TextEncoder().encode(JSON.stringify({
        assistant_message_id: "assistant-1",
        category: "general",
        chat_id: "chat-1",
        content: "Recovered response",
        job_id: "job-1",
        key_version: 1,
        model_name: "model-1",
        turn_id: "turn-1",
      })),
    );
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content",
      encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category",
      encrypted_model_name: "encrypted-model",
    });
    const service = {
      dispatchEvent: vi.fn(),
      hasCompletedInitialSync_FOR_HANDLERS_ONLY: false,
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn().mockResolvedValue(undefined),
    };

    const recovery = handleRecoveryJobsAvailableImpl(service as unknown as ChatSynchronizationService, {
      jobs: [{
        job_id: "job-1",
        chat_id: "chat-1",
        turn_id: "turn-1",
        assistant_message_id: "assistant-1",
        chat_key_version: 1,
      }],
    });

    await vi.advanceTimersByTimeAsync(21_000);
    expect(claimRequestId).toBeUndefined();
    service.hasCompletedInitialSync_FOR_HANDLERS_ONLY = true;
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => {
      expect(claimRequestId).toEqual(expect.any(String));
    });
    expect(service.requestChatContentBatch_FOR_HANDLERS_ONLY).toHaveBeenCalledWith(["chat-1"]);

    handlers.get("recovery_job_claimed")?.({
      job_id: "job-1",
      request_id: claimRequestId,
      state: "LEASED",
      lease_token: "lease-token",
      lease_generation: 2,
      sealed_payload: '{"v":1}',
      chat_id: "chat-1",
      turn_id: "turn-1",
      assistant_message_id: "assistant-1",
      chat_key_version: 1,
    });
    await vi.waitFor(() => {
      expect(persistRequestId).toEqual(expect.any(String));
    });
    handlers.get("recovery_job_persisted")?.({
      job_id: "job-1",
      request_id: persistRequestId,
      state: "TERMINAL",
      committed_messages_v: 3,
    });
    await recovery;

    expect(mocks.chatDB.saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: "assistant-1", status: "synced" }),
    );
  });

  // contract-test: direct surface=gui.web assertions=chats.completion.lease-fenced,chats.message.identity-idempotent
  it("refreshes the chat version and retries terminal persistence after a recovery version conflict", async () => {
    const handlers = new Map<string, Set<(payload: unknown) => void>>();
    const emit = (type: string, payload: unknown) => {
      for (const handler of Array.from(handlers.get(type) ?? [])) handler(payload);
    };
    let claimRequestId: string | undefined;
    const persistRequestIds: string[] = [];
    const persistExpectedVersions: unknown[] = [];
    const persistCreatedAts: unknown[] = [];
    let currentMessagesV = 2;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(
      JSON.stringify({ chat_id: "chat-1", messages_v: 4 }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      const set = handlers.get(type) ?? new Set();
      set.add(handler);
      handlers.set(type, set);
    });
    mocks.webSocketService.off.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.get(type)?.delete(handler);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (
      type: string,
      payload: Record<string, unknown>,
    ) => {
      if (type === "recovery_job_claim") {
        claimRequestId = payload.request_id as string;
      }
      if (type === "recovery_job_persist") {
        persistRequestIds.push(payload.request_id as string);
        persistExpectedVersions.push(payload.expected_messages_v);
        persistCreatedAts.push((payload.encrypted_assistant_message as Record<string, unknown>).created_at);
      }
    });
    mocks.chatDB.getChat.mockImplementation(async () => ({
      chat_id: "chat-1",
      user_id: "user-1",
      messages_v: currentMessagesV,
    }));
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.deriveChatCompletionRecoveryKeypair.mockResolvedValue({ privateKey: "private-key" });
    mocks.openChatCompletionRecoveryEnvelope.mockResolvedValue(
      new TextEncoder().encode(JSON.stringify({
        assistant_message_id: "assistant-1",
        category: "general",
        chat_id: "chat-1",
        content: "Recovered response",
        job_id: "job-1",
        key_version: 1,
        model_name: "model-1",
        turn_id: "turn-1",
      })),
    );
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content",
      encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category",
      encrypted_model_name: "encrypted-model",
    });
    let contentBatchRequests = 0;
    const service = {
      dispatchEvent: vi.fn(),
      hasCompletedInitialSync_FOR_HANDLERS_ONLY: true,
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn().mockImplementation(async () => {
        contentBatchRequests += 1;
        if (contentBatchRequests > 1) currentMessagesV = 4;
      }),
    } as unknown as ChatSynchronizationService;

    const recovery = handleRecoveryJobsAvailableImpl(service, {
      jobs: [{
        job_id: "job-1",
        chat_id: "chat-1",
        turn_id: "turn-1",
        assistant_message_id: "assistant-1",
        chat_key_version: 1,
      }],
    });
    await vi.waitFor(() => {
      expect(claimRequestId).toEqual(expect.any(String));
    });
    emit("recovery_job_claimed", {
      job_id: "job-1",
      request_id: claimRequestId,
      state: "LEASED",
      lease_token: "lease-token",
      lease_generation: 2,
      sealed_payload: '{"v":1}',
      chat_id: "chat-1",
      turn_id: "turn-1",
      assistant_message_id: "assistant-1",
      chat_key_version: 1,
    });
    await vi.waitFor(() => {
      expect(persistRequestIds).toHaveLength(1);
    });
    emit("error", {
      code: "version_conflict",
      job_id: "job-1",
      request_id: persistRequestIds[0],
      message: "Encrypted completion recovery was rejected.",
    });
    await vi.waitFor(() => {
      expect(persistRequestIds).toHaveLength(2);
    });
    emit("recovery_job_persisted", {
      job_id: "job-1",
      request_id: persistRequestIds[1],
      state: "TERMINAL",
      committed_messages_v: 5,
    });
    await recovery;

    expect(persistExpectedVersions).toEqual([2, 4]);
    expect(persistCreatedAts).toEqual([1_700_000_001, 1_700_000_001]);
    expect(mocks.ensureChatKeySafeForWrite).toHaveBeenCalledWith(
      "chat-1",
      new Uint8Array([1, 2, 3]),
      "completion recovery",
      { reportFailure: false },
    );
    expect(service.requestChatContentBatch_FOR_HANDLERS_ONLY).toHaveBeenCalledTimes(1);
    expect(mocks.chatDB.saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: "assistant-1", status: "synced", created_at: 1_700_000_001 }),
    );
    expect(mocks.chatDB.updateChat).toHaveBeenCalledWith(
      expect.objectContaining({ messages_v: 5 }),
    );
    expect(consoleError).not.toHaveBeenCalledWith(
      expect.stringContaining("[ChatSyncService:Recovery] Failed recovery job"),
      expect.anything(),
    );
    consoleError.mockRestore();
  });

  // contract-test: direct surface=gui.web assertions=chats.completion.lease-fenced,chats.message.identity-idempotent
  it("ignores delayed claim and persist frames from an earlier recovery attempt", async () => {
    vi.useFakeTimers();
    let requestCounter = 0;
    vi.spyOn(crypto, "randomUUID").mockImplementation(
      () => `recovery-request-${requestCounter += 1}` as `${string}-${string}-${string}-${string}-${string}`,
    );
    const handlers = new Map<string, (payload: unknown) => void>();
    let claimAttempts = 0;
    let persistAttempts = 0;
    let firstClaimRequestId: string | undefined;
    let secondClaimRequestId: string | undefined;
    let firstPersistRequestId: string | undefined;
    let secondPersistRequestId: string | undefined;
    const sendClaimed = (requestId: string) => {
      handlers.get("recovery_job_claimed")?.({
        job_id: "job-1",
        request_id: requestId,
        state: "LEASED",
        lease_token: "lease-token",
        lease_generation: 2,
        sealed_payload: '{"v":1}',
        chat_id: "chat-1",
        turn_id: "turn-1",
        assistant_message_id: "assistant-1",
        chat_key_version: 1,
      });
    };
    const sendPersisted = (requestId: string) => {
      handlers.get("recovery_job_persisted")?.({
        job_id: "job-1",
        request_id: requestId,
        state: "TERMINAL",
        committed_messages_v: 3,
      });
    };
    const advanceUntil = async (predicate: () => boolean) => {
      for (let elapsed = 0; elapsed < 80_000 && !predicate(); elapsed += 1_000) {
        await vi.advanceTimersByTimeAsync(1_000);
        await vi.advanceTimersByTimeAsync(0);
      }
    };
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.set(type, handler);
    });
    mocks.webSocketService.off.mockImplementation((type: string) => {
      handlers.delete(type);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (
      type: string,
      payload: Record<string, unknown>,
    ) => {
      if (type === "recovery_job_claim") {
        claimAttempts += 1;
        if (claimAttempts === 1) {
          firstClaimRequestId = payload.request_id as string;
        } else {
          secondClaimRequestId = payload.request_id as string;
        }
      }
      if (type === "recovery_job_persist") {
        persistAttempts += 1;
        if (persistAttempts === 1) {
          firstPersistRequestId = payload.request_id as string;
        } else {
          secondPersistRequestId = payload.request_id as string;
        }
      }
    });
    mocks.chatDB.getMessage.mockResolvedValue(undefined);
    mocks.chatDB.getChat.mockResolvedValue({
      chat_id: "chat-1",
      user_id: "user-1",
      messages_v: 2,
    });
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.deriveChatCompletionRecoveryKeypair.mockResolvedValue({ privateKey: "private-key" });
    mocks.openChatCompletionRecoveryEnvelope.mockResolvedValue(
      new TextEncoder().encode(JSON.stringify({
        assistant_message_id: "assistant-1",
        category: "general",
        chat_id: "chat-1",
        content: "Recovered response",
        job_id: "job-1",
        key_version: 1,
        model_name: "model-1",
        turn_id: "turn-1",
      })),
    );
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content",
      encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category",
      encrypted_model_name: "encrypted-model",
    });
    const service = {
      dispatchEvent: vi.fn(),
      hasCompletedInitialSync_FOR_HANDLERS_ONLY: true,
      requestChatContentBatch_FOR_HANDLERS_ONLY: vi.fn().mockResolvedValue(undefined),
    } as unknown as ChatSynchronizationService;

    let recoverySettled = false;
    const recovery = handleRecoveryJobsAvailableImpl(service, {
      jobs: [{
        job_id: "job-1",
        chat_id: "chat-1",
        turn_id: "turn-1",
        assistant_message_id: "assistant-1",
        chat_key_version: 1,
      }],
    }).then(() => {
      recoverySettled = true;
    });

    await advanceUntil(() => firstClaimRequestId !== undefined);
    expect(firstClaimRequestId).toEqual(expect.any(String));

    await advanceUntil(() => secondClaimRequestId !== undefined);
    sendClaimed(firstClaimRequestId!);
    handlers.get("error")?.({
      code: "recovery_job_expired",
      job_id: "job-1",
      request_id: firstClaimRequestId,
      message: "Late error for the original claim.",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(persistAttempts).toBe(0);

    expect(secondClaimRequestId).toEqual(expect.any(String));
    expect(secondClaimRequestId).not.toBe(firstClaimRequestId);
    expect(recoverySettled).toBe(false);
    sendClaimed(secondClaimRequestId!);

    await advanceUntil(() => firstPersistRequestId !== undefined);
    expect(firstPersistRequestId).toEqual(expect.any(String));

    await advanceUntil(() => secondPersistRequestId !== undefined);
    sendPersisted(firstPersistRequestId!);
    handlers.get("error")?.({
      code: "stale_lease",
      job_id: "job-1",
      request_id: firstPersistRequestId,
      message: "Late error for the original persistence request.",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.chatDB.saveMessage).not.toHaveBeenCalled();

    expect(secondPersistRequestId).toEqual(expect.any(String));
    expect(secondPersistRequestId).not.toBe(firstPersistRequestId);
    expect(recoverySettled).toBe(false);
    sendPersisted(secondPersistRequestId!);
    await recovery;

    expect(mocks.chatDB.getEncryptedFields).toHaveBeenCalledOnce();
    expect(mocks.webSocketService.sendMessage).toHaveBeenNthCalledWith(
      4,
      "recovery_job_persist",
      expect.objectContaining({
        job_id: "job-1",
        lease_token: "lease-token",
        lease_generation: 2,
        expected_messages_v: 2,
      }),
    );
    expect(mocks.chatDB.saveMessage).toHaveBeenCalledTimes(1);
    expect(claimAttempts).toBe(2);
    expect(persistAttempts).toBe(2);
    expect(mocks.chatDB.updateChat).toHaveBeenCalledWith(
      expect.objectContaining({ messages_v: 3 }),
    );
  });
});


describe("memory consent request persistence", () => {
  beforeEach(() => {
    resetHoistedMocks();
    mocks.chatKeyManager.getKey.mockResolvedValue("chat-key");
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.encryptWithChatKey.mockResolvedValue("client-ciphertext");
    mocks.chatDB.saveMessage.mockResolvedValue(undefined);
  });

  // contract-test: direct surface=gui.web assertions=app-memories.conversation.request-convergence,app-memories.privacy.client-encrypted
  it("reuses the server request identity on repeated web delivery and sends only ciphertext", async () => {
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    for (let delivery = 0; delivery < 2; delivery++) {
      await saveAppSettingsMemoriesRequestMessage(service, "chat-1", "user-1", "request-1", ["mail-writing_styles"], [{ appId: "mail", itemType: "writing_styles", entryCount: 1 }]);
    }
    expect(mocks.webSocketService.sendMessage).toHaveBeenCalledTimes(2);
    for (const [event, payload] of mocks.webSocketService.sendMessage.mock.calls) {
      expect(event).toBe("chat_system_message_added");
      expect(payload.message.message_id).toBe("request-1");
      expect(payload.message.encrypted_content).toBe("client-ciphertext");
      expect(payload.message.content).toBeUndefined();
    }
    const plaintext = JSON.parse(mocks.encryptWithChatKey.mock.calls[0][0]);
    expect(plaintext.categories[0].entryCount).toBe(1);
    expect(plaintext.action).toBeUndefined();
  });
});


describe("recovered mixed auto/ask memory approval", () => {
  const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
  const doc = (id: string, load_mode: string) => ({
    id, source: "personal", document: `---\ntitle: ${id}\nload_mode: ${load_mode}\n---\nBody of ${id}`,
  });
  beforeEach(() => {
    resetHoistedMocks();
    mocks.localMemories.load.mockResolvedValue([doc("personal:auto", "auto_include"), doc("personal:ask", "ask_first")]);
    mocks.permission.request = {
      requestId: "mixed-request", chatId: "chat-1", autoMemoryIds: ["personal:auto"],
      categories: [{ key: "memory-personal:ask", appId: "memory", itemType: "personal:ask" }],
    };
    mocks.chatDB.saveMessage.mockResolvedValue(undefined);
  });
  afterEach(() => { removePendingPermissionRequest("mixed-request"); mocks.permission.request = null; });

  // contract-test: direct surface=gui.web assertions=app-memories.load-modes,app-memories.conversation.explicit-approval
  it("answers auto entries together with the approved ask-first entry after recovery", async () => {
    const response = vi.fn(async (_entries: unknown) => {});
    registerMemoryPermissionResponseTransport("mixed-request", response);
    await handlePermissionDialogConfirm(service, "mixed-request", ["memory-personal:ask"]);
    const sent = response.mock.calls[0][0] as Array<{ item_key: string }>;
    expect(sent.map((entry) => entry.item_key).sort()).toEqual(["personal:ask", "personal:auto"]);
  });

  // contract-test: direct surface=gui.web assertions=app-memories.load-modes,app-memories.conversation.explicit-approval
  it("still answers the auto entry, and no ask-first content, when the recovered dialog is rejected", async () => {
    const response = vi.fn(async (_entries: unknown) => {});
    registerMemoryPermissionResponseTransport("mixed-request", response);
    await handlePermissionDialogExclude(service, "mixed-request");
    const sent = response.mock.calls[0][0] as Array<{ item_key: string }>;
    expect(sent.map((entry) => entry.item_key)).toEqual(["personal:auto"]);
  });
});

describe("voice memory permission continuation", () => {
  const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
  beforeEach(() => {
    resetHoistedMocks();
    mocks.permission.request = { requestId: "voice-request", chatId: "chat-1", categories: [
      { key: "health-medical_history", appId: "health", itemType: "medical_history" },
    ] };
    mocks.chatDB.getAppSettingsMemoriesEntriesByAppAndType.mockResolvedValue([
      { id: "allowed", encrypted_item_json: "cipher-allowed" },
      { id: "unselected", encrypted_item_json: "cipher-unselected" },
    ]);
    mocks.privateMemories.decrypt.mockResolvedValue('{"private":"selected only"}');
  });
  afterEach(() => { removePendingPermissionRequest("voice-request"); mocks.permission.request = null; });

  // contract-test: supporting surface=gui.web assertions=video-call.chat.memories-and-focus,video-call.privacy
  it("decrypts only approved entries and resumes the issuing call transport", async () => {
    const response = vi.fn(async (_entries: unknown) => {});
    registerMemoryPermissionResponseTransport("voice-request", response);
    await handlePermissionDialogConfirm(service, "voice-request", ["health-medical_history"],
      new Map([["health-medical_history", ["allowed"]]]));
    expect(mocks.privateMemories.decrypt).toHaveBeenCalledExactlyOnceWith("cipher-allowed");
    expect(response).toHaveBeenCalledExactlyOnceWith([
      { app_id: "health", item_key: "medical_history", content: { private: "selected only" } },
    ]);
    expect(mocks.privateMemories.send).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=video-call.chat.memories-and-focus,video-call.privacy
  it("refuses a recovered voice request whose owning call transport has ended", async () => {
    mocks.permission.request = { ...mocks.permission.request, responseTransport: "voice" };
    await handlePermissionDialogConfirm(service, "voice-request", ["health-medical_history"]);
    expect(mocks.privateMemories.decrypt).not.toHaveBeenCalled();
    expect(mocks.privateMemories.send).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=video-call.chat.memories-and-focus,video-call.privacy
  it("continues rejection without decrypting private data or starting ordinary inference", async () => {
    const response = vi.fn(async (_entries: unknown) => {});
    registerMemoryPermissionResponseTransport("voice-request", response);
    await handlePermissionDialogExclude(service, "voice-request");
    expect(response).toHaveBeenCalledExactlyOnceWith([]);
    expect(mocks.privateMemories.decrypt).not.toHaveBeenCalled();
    expect(mocks.privateMemories.send).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=video-call.chat.memories-and-focus,video-call.privacy
  it("resumes the call safely when selected memory entries are no longer available", async () => {
    const response = vi.fn(async (_entries: unknown) => {});
    registerMemoryPermissionResponseTransport("voice-request", response);
    mocks.chatDB.getAppSettingsMemoriesEntriesByAppAndType.mockResolvedValue([]);
    await handlePermissionDialogConfirm(service, "voice-request", ["health-medical_history"]);
    expect(response).toHaveBeenCalledExactlyOnceWith([]);
    expect(mocks.privateMemories.send).not.toHaveBeenCalled();
  });
});

describe("Memory release anonymization (D-5)", () => {
  const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
  const mapping = { placeholder: "[EMAIL_1]", original: "jane.doe@example.org", type: "EMAIL" };
  beforeEach(() => {
    resetHoistedMocks();
    mocks.permission.request = { requestId: "anon-request", chatId: "chat-1", messageId: "user-msg-1", categories: [
      { key: "health-medical_history", appId: "health", itemType: "medical_history" },
    ] };
    mocks.chatDB.getAppSettingsMemoriesEntriesByAppAndType.mockResolvedValue([{ id: "e1", encrypted_item_json: "cipher" }]);
    mocks.privateMemories.decrypt.mockResolvedValue('{"note":"mail jane.doe@example.org"}');
    mocks.memoryPrivacy.anonymize.mockImplementation(async (_chatId: string, entries: unknown[]) => ({
      entries: (entries as Array<Record<string, unknown>>).map((entry) => ({ ...entry, content: { note: "mail [EMAIL_1]" } })),
      addedMappings: [mapping],
    }));
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1]));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.encryptWithChatKey.mockImplementation(async () => "encrypted-content");
    mocks.chatDB.saveMessage.mockResolvedValue(undefined);
  });
  afterEach(() => { removePendingPermissionRequest("anon-request"); mocks.permission.request = null; });

  // contract-test: direct surface=gui.web assertions=app-memories.load-modes,app-memories.privacy.anonymized-on-send
  it("automatically releases anonymized Memory content and records its id without a request card", async () => {
    mocks.chatDB.getMessagesForChat.mockResolvedValue([]);
    mocks.localMemories.load.mockResolvedValue([{
      id: "personal:contact", source: "personal",
      document: "---\ntitle: Contact details\n---\nEmail jane.doe@example.org.",
    }]);
    const response = vi.fn(async (_entries: unknown) => {});
    await handleRequestAppSettingsMemoriesImpl(service, {
      request_id: "auto-anon-request",
      chat_id: "chat-1",
      message_id: "user-msg-1",
      requested_keys: ["memory-personal:contact"],
      yaml_content: "",
    }, response);
    expect(response).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(response.mock.calls[0][0]);
    expect(sent).toContain("[EMAIL_1]");
    expect(sent).not.toContain("jane.doe@example.org");
    const stored = mocks.chatDB.saveMessage.mock.calls.map(([message]) => JSON.parse(message.content));
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((row) => row.type === "app_settings_memories_response")).toBe(true);
    expect(stored[0].categories).toEqual([{ appId: "memory", itemType: "personal:contact", entryCount: 1 }]);
    expect(stored[0].pii_mappings).toEqual([mapping]);
    expect(mocks.notificationStore.addNotificationWithOptions).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=app-memories.conversation.explicit-approval
  it("sends only anonymized bodies and stores the added mappings in the response content", async () => {
    const response = vi.fn(async (_entries: unknown) => {});
    registerMemoryPermissionResponseTransport("anon-request", response);
    await handlePermissionDialogConfirm(service, "anon-request", ["health-medical_history"]);
    expect(mocks.memoryPrivacy.anonymize).toHaveBeenCalledWith("chat-1", expect.any(Array));
    const sent = JSON.stringify(response.mock.calls[0][0]);
    expect(sent).toContain("[EMAIL_1]");
    expect(sent).not.toContain("jane.doe@example.org");
    const stored = mocks.chatDB.saveMessage.mock.calls[0][0] as { content: string };
    const content = JSON.parse(stored.content);
    expect(content.type).toBe("app_settings_memories_response");
    expect(content.pii_mappings).toEqual([mapping]);
    // The mappings leave the device only inside the chat-key-encrypted content.
    expect(mocks.webSocketService.sendMessage.mock.calls.every(([, payload]) =>
      !JSON.stringify(payload).includes("jane.doe@example.org"))).toBe(true);
  });
});

describe("recovery output discovery after durable ACK", () => {
  beforeEach(() => {
    resetRecoveryLifecycleImpl();
    resetHoistedMocks();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true, writable: true });
    Object.defineProperty(window, "clearTimeout", { value: globalThis.clearTimeout, configurable: true, writable: true });
    mocks.chatDB.getChat.mockImplementation(async (id: string) => ({
      chat_id: id, user_id: "owner-1", messages_v: 1,
      encrypted_chat_key: "wrapped-chat-key", encrypted_title: "encrypted-title",
    }));
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.ensureChatKeySafeForWrite.mockResolvedValue(true);
    mocks.deriveChatCompletionRecoveryKeypair.mockResolvedValue({ privateKey: "private-key" });
    mocks.openRecoveryOutputEnvelope.mockResolvedValue(new TextEncoder().encode(JSON.stringify({
      record_id: "record-1", target_chat_id: "child-1", subject_id: "message-1",
      output_kind: "message", output_version: 1,
      content: { role: "user", content: "Recovered text", category: null,
        model_name: null, created_at: 1_700_000_001 },
    })));
    mocks.chatDB.getEncryptedFields.mockResolvedValue({
      encrypted_content: "encrypted-content", encrypted_sender_name: "encrypted-sender",
      encrypted_category: "encrypted-category", encrypted_model_name: "encrypted-model",
    });
  });
  afterEach(() => resetRecoveryLifecycleImpl());

  const output = {
    record_id: "record-1", root_chat_id: "root-1", target_chat_id: "child-1",
    turn_id: "turn-1", subject_id: "message-1", output_kind: "message" as const,
    output_version: 1, chat_key_version: 1, message_role: "user" as const,
  };

  // contract-test: direct surface=gui.web assertions=storage.background.complete-sealed-recovery,chats.persistence.client-encrypted
  it("does not re-fetch an output from a queued duplicate discovery after ACK and local save", async () => {
    const handlers = new Map<string, Set<(payload: unknown) => void>>();
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      const set = handlers.get(type) ?? new Set(); set.add(handler); handlers.set(type, set);
    });
    mocks.webSocketService.off.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.get(type)?.delete(handler);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (type: string, request: Record<string, unknown>) => {
      queueMicrotask(() => {
        const reply = type === "recovery_output_get" ? {
          ...output, request_id: request.request_id, root_hashed_team_id: null,
          sealed_payload: "{}", messages_v: 1, encrypted_chat_key: "wrapped-chat-key",
          encrypted_title: "encrypted-title",
        } : {
          record_id: output.record_id, request_id: request.request_id,
          state: "ACKNOWLEDGED", committed_messages_v: 2,
        };
        const event = type === "recovery_output_get" ? "recovery_output_ready" : "recovery_output_persisted";
        for (const handler of handlers.get(event) ?? []) handler(reply);
      });
    });
    const service = { dispatchEvent: vi.fn(), hasCompletedInitialSync_FOR_HANDLERS_ONLY: true } as unknown as ChatSynchronizationService;
    const firstPage = handleRecoveryOutputsAvailableImpl(service, { outputs: [output] });
    const duplicatePage = handleRecoveryOutputsAvailableImpl(service, { outputs: [output] });
    await Promise.all([firstPage, duplicatePage]);
    expect(mocks.webSocketService.sendMessage.mock.calls.filter(([type]) => type === "recovery_output_get")).toHaveLength(1);
    expect(mocks.webSocketService.sendMessage.mock.calls.filter(([type]) => type === "recovery_output_persist_message")).toHaveLength(1);
    expect(mocks.chatDB.saveMessage).toHaveBeenCalledTimes(1);
    expect(mocks.chatDB.updateChat).toHaveBeenCalledTimes(1);

    // A reused record ID with changed immutable metadata is never silently skipped.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await handleRecoveryOutputsAvailableImpl(service, { outputs: [{ ...output, output_version: 2 }] });
    expect(mocks.webSocketService.sendMessage.mock.calls.filter(([type]) => type === "recovery_output_get")).toHaveLength(2);
    expect(mocks.chatDB.saveMessage).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalled();

    // Session reset removes the local ACK memory; the server must decide anew.
    resetRecoveryLifecycleImpl();
    await handleRecoveryOutputsAvailableImpl(service, { outputs: [output] });
    expect(mocks.webSocketService.sendMessage.mock.calls.filter(([type]) => type === "recovery_output_get")).toHaveLength(3);
  });

  // contract-test: supporting surface=gui.web assertions=storage.background.complete-sealed-recovery
  it("retries an output when the first persist is denied, without treating an attempted write as ACKed", async () => {
    let denyPersist = true;
    const handlers = new Map<string, Set<(payload: unknown) => void>>();
    mocks.webSocketService.on.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      const set = handlers.get(type) ?? new Set(); set.add(handler); handlers.set(type, set);
    });
    mocks.webSocketService.off.mockImplementation((type: string, handler: (payload: unknown) => void) => {
      handlers.get(type)?.delete(handler);
    });
    mocks.webSocketService.sendMessage.mockImplementation(async (type: string, request: Record<string, unknown>) => {
      queueMicrotask(() => {
        const event = type === "recovery_output_get" ? "recovery_output_ready"
          : denyPersist ? "error" : "recovery_output_persisted";
        const reply = type === "recovery_output_get" ? {
          ...output, request_id: request.request_id, root_hashed_team_id: null,
          sealed_payload: "{}", messages_v: 1, encrypted_chat_key: "wrapped-chat-key",
          encrypted_title: "encrypted-title",
        } : denyPersist ? {
          job_id: output.record_id, request_id: request.request_id,
          code: "recovery_output_denied", message: "Write denied",
        } : {
          record_id: output.record_id, request_id: request.request_id,
          state: "ACKNOWLEDGED", committed_messages_v: 2,
        };
        for (const handler of handlers.get(event) ?? []) handler(reply);
      });
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const service = { dispatchEvent: vi.fn(), hasCompletedInitialSync_FOR_HANDLERS_ONLY: true } as unknown as ChatSynchronizationService;
    await handleRecoveryOutputsAvailableImpl(service, { outputs: [output] });
    await handleRecoveryOutputsAvailableImpl(service, { outputs: [output] });
    expect(mocks.webSocketService.sendMessage.mock.calls.filter(([type]) => type === "recovery_output_get")).toHaveLength(2);
    expect(mocks.webSocketService.sendMessage.mock.calls.filter(([type]) => type === "recovery_output_persist_message")).toHaveLength(2);
    expect(mocks.chatDB.saveMessage).not.toHaveBeenCalled();
    expect(consoleError).toHaveBeenCalledWith("[ChatSyncService:Recovery] Output recovery failed:",
      expect.objectContaining({ record_id: output.record_id }), expect.any(Error));

    // Even a durable ACK cannot mask a failed required local save.
    denyPersist = false;
    mocks.chatDB.saveMessage.mockRejectedValueOnce(new Error("Local save failed"));
    await handleRecoveryOutputsAvailableImpl(service, { outputs: [output] });
    await handleRecoveryOutputsAvailableImpl(service, { outputs: [output] });
    expect(mocks.webSocketService.sendMessage.mock.calls.filter(([type]) => type === "recovery_output_get")).toHaveLength(4);
    expect(mocks.chatDB.saveMessage).toHaveBeenCalledTimes(2);
    expect(mocks.chatDB.updateChat).toHaveBeenCalledTimes(1);
  });
});


describe('cross-device system message status', () => {
  beforeEach(() => {
    resetHoistedMocks();
    mocks.workspace.identity = 'owner-a';
    mocks.chatDB.getRawChat.mockResolvedValue({
      chat_id: 'chat-1', messages_v: 0, encrypted_chat_key: 'persisted-wrapper',
    });
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array(32));
  });

  // contract-test: supporting surface=gui.web assertions=auth.secrets.lifecycle
  it('discards a system broadcast if the workspace changes during lazy key lookup', async () => {
    mocks.chatKeyManager.getKey.mockImplementationOnce(async () => {
      mocks.workspace.identity = 'owner-b';
      return new Uint8Array(32);
    });
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    await handleNewSystemMessageImpl(service, {
      event: 'new_system_message', chat_id: 'chat-1',
      data: { message_id: 'call-event', role: 'system', encrypted_content: 'ciphertext', created_at: 1700000000 },
      versions: { messages_v: 1 },
    });
    expect(mocks.chatDB.saveMessage).not.toHaveBeenCalled();
    expect(service.dispatchEvent).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=video-call.chat.call-events,video-call.lifecycle.recovery-and-billing
  it.each([undefined, 'synced', 'waiting_for_user'])(
    'uses neutral status for an omitted lifecycle status and preserves explicit status %s', async status => {
      const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
      await handleNewSystemMessageImpl(service, {
        event: 'new_system_message', chat_id: 'chat-1',
        data: { message_id: 'call-event', role: 'system', encrypted_content: 'ciphertext', created_at: 1700000000,
          ...(status ? { status } : {}) }, versions: { messages_v: 1 },
      });
      expect(mocks.chatKeyManager.getKey).toHaveBeenCalledWith('chat-1');
      expect(mocks.chatDB.saveMessage).toHaveBeenCalledWith(expect.objectContaining({
        message_id: 'call-event', status: status ?? 'synced',
      }));
    });
});
