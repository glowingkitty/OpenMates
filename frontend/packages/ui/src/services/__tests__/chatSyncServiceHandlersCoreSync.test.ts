// frontend/packages/ui/src/services/__tests__/chatSyncServiceHandlersCoreSync.test.ts
// Regression coverage for Phase 1a sync metadata handling.
// Phase 1a must use the shared merge policy so partial server/cache payloads
// cannot overwrite locally valid encrypted chat header metadata with nulls.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import type { ChatSynchronizationService } from "../chatSyncService";
import { chatSyncActivity } from "../../stores/chatSyncActivityStore";
import { beginOfflineSyncBatch } from "../offlineSyncBatch";
import {
  handleChatContentBatchResponseImpl,
  handleCacheStatusResponseImpl,
  handlePhase1LastChatImpl,
  handleOfflineSyncCompleteImpl,
} from "../chatSyncServiceHandlersCoreSync";
import { activeTeamContext } from "../../stores/teamStore";
import { userProfile } from "../../stores/userProfile";
import { websocketStatus } from "../../stores/websocketStatusStore";
import { invalidateWorkspaceCaches } from "../workspaceCacheLifecycle";
import { makeDeferredDraftDeleteId } from "../deferredDraftDeleteIntent";
import type { Chat } from "../../types/chat";

const mocks = vi.hoisted(() => ({
  existingChat: {
    chat_id: "chat-1",
    encrypted_title: "local-encrypted-title",
    encrypted_icon: "local-encrypted-icon",
    encrypted_category: "local-encrypted-category",
    encrypted_chat_key: "same-key",
    messages_v: 4,
    title_v: 1,
    draft_v: 0,
    unread_count: 0,
    created_at: 100,
    updated_at: 200,
    last_edited_overall_timestamp: 200,
  },
  chatDB: {
    init: vi.fn(),
    getChat: vi.fn(),
    getRawChat: vi.fn(),
    upsertRawChat: vi.fn(),
    setTeamDraftPendingSync: vi.fn(),
    addChat: vi.fn(),
    batchSaveMessages: vi.fn(),
    getMessage: vi.fn(),
    saveChatCompressionCheckpoint: vi.fn(),
    updateChat: vi.fn(),
    getMessageCountForChat: vi.fn(),
    saveEncryptedNewChatSuggestions: vi.fn(),
    getOfflineChanges: vi.fn(),
    getTransaction: vi.fn(),
    deleteOfflineChange: vi.fn(),
  },
  userDB: {
    getUserProfile: vi.fn(),
  },
  chatListCache: {
    upsertChat: vi.fn(),
  },
  chatKeyManager: {
    getKey: vi.fn(),
    receiveKeyFromServer: vi.fn(),
    acceptServerKeyForMismatch: vi.fn(),
    removeKey: vi.fn(),
  },
  decryptWithChatKey: vi.fn(),
  phasedSyncState: {
    setRecentChats: vi.fn(),
    setResumeChatData: vi.fn(),
    markSyncPending: vi.fn(),
  },
  dailyInspirationStore: {
    markPhase1Empty: vi.fn(),
    setInspirations: vi.fn(),
  },
  activeChatStore: {
    get: vi.fn((): string | null => null),
  },
  notificationStore: {
    chatMessage: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn(),
  },
}));

vi.mock("../db", () => ({ chatDB: mocks.chatDB }));
vi.mock("../userDB", () => ({ userDB: mocks.userDB }));
vi.mock("../chatListCache", () => ({ chatListCache: mocks.chatListCache }));
vi.mock("../encryption/ChatKeyManager", () => ({
  chatKeyManager: mocks.chatKeyManager,
}));
vi.mock("../encryption/MessageEncryptor", () => ({
  decryptWithChatKey: mocks.decryptWithChatKey,
}));
vi.mock("../../stores/phasedSyncStateStore", () => ({
  phasedSyncState: mocks.phasedSyncState,
}));
vi.mock("../../stores/dailyInspirationStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/dailyInspirationStore")>()),
  dailyInspirationStore: mocks.dailyInspirationStore,
}));
vi.mock("../../stores/notificationStore", () => ({
  notificationStore: mocks.notificationStore,
}));
vi.mock("../../stores/activeChatStore", () => ({
  activeChatStore: mocks.activeChatStore,
}));
vi.mock("../chatSyncMessageKeyGuard", () => ({
  filterPersistableSyncedMessages: vi.fn(async (messages) => messages),
  filterPersistableSyncedMessagesWithSkipped: vi.fn(async (messages) => ({
    messages,
    skippedChatIds: new Set(),
  })),
  markSyncedMessagesDeferred: vi.fn(),
}));

afterEach(() => {
  chatSyncActivity.clear();
  vi.unstubAllGlobals();
});

describe("handleOfflineSyncCompleteImpl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userProfile.update((profile) => ({ ...profile, user_id: "member-1" }));
    activeTeamContext.set({ team: null, teamId: null, epoch: 0 });
    mocks.chatDB.getOfflineChanges.mockResolvedValue([]);
    mocks.chatDB.deleteOfflineChange.mockResolvedValue(undefined);
  });

  // contract-test: direct surface=gui.web assertions=drafts.sync.version-authoritative
  it.each(["commit", "abort"])("drains newer edits only after cleanup %s", async (outcome) => {
    const tx = { oncomplete: null as (() => void) | null, onabort: null as (() => void) | null,
      onerror: null as (() => void) | null };
    mocks.chatDB.getTransaction.mockResolvedValue(tx);
    const sendOfflineChanges = vi.fn().mockResolvedValue(undefined);
    const service = { dispatchEvent: vi.fn(), sendOfflineChanges } as unknown as ChatSynchronizationService;
    const batchId = beginOfflineSyncBatch(["accepted"]);
    await handleOfflineSyncCompleteImpl(service, { batch_id: batchId!, successful_change_ids: ["accepted"],
      processed: 1, errors: 0, conflicts: 0 });
    expect(beginOfflineSyncBatch(["accepted", "newer"])).toBeNull();
    expect(sendOfflineChanges).not.toHaveBeenCalled();
    if (outcome === "commit") tx.oncomplete?.();
    else tx.onabort?.();
    expect(sendOfflineChanges).toHaveBeenCalledTimes(outcome === "commit" ? 1 : 0);
  });

  // contract-test: direct surface=gui.web assertions=teams.context.full-switch-local,drafts.sync.version-authoritative
  it.each(["account", "Team epoch", "cache", "socket"])("does not delete queued rows when %s changes while opening its transaction", async (kind) => {
    let finish!: (value: unknown) => void;
    mocks.chatDB.getTransaction.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    const batchId = beginOfflineSyncBatch(["old-change"]);
    const receipt = handleOfflineSyncCompleteImpl(service, { batch_id: batchId!,
      successful_change_ids: ["old-change"], processed: 1, errors: 1, conflicts: 1 });
    await vi.waitFor(() => expect(mocks.chatDB.getTransaction).toHaveBeenCalledOnce());
    if (kind === "account") userProfile.update((profile) => ({ ...profile, user_id: "member-2" }));
    if (kind === "Team epoch") activeTeamContext.set({ team: null, teamId: null, epoch: 1 });
    if (kind === "cache") invalidateWorkspaceCaches();
    if (kind === "socket") { websocketStatus.setStatus("disconnected"); websocketStatus.setStatus("connected"); }
    const tx = { abort: vi.fn() };
    finish(tx);
    await receipt;
    expect(tx.abort).toHaveBeenCalledOnce();
    expect(mocks.chatDB.deleteOfflineChange).not.toHaveBeenCalled();
    expect(mocks.notificationStore.warning).not.toHaveBeenCalled();
    expect(mocks.notificationStore.error).not.toHaveBeenCalled();
    expect(service.dispatchEvent).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
  it("ends offline activity and keeps error and conflict notices", async () => {
    const tx = { oncomplete: null as (() => void) | null };
    mocks.chatDB.getTransaction.mockResolvedValue(tx);
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    chatSyncActivity.beginOffline();
    const batchId = beginOfflineSyncBatch(["change-1"]);
    expect(batchId).not.toBeNull();

    await handleOfflineSyncCompleteImpl(service, { batch_id: batchId!, successful_change_ids: ["change-1"], processed: 1, errors: 1, conflicts: 2 });
    expect(get(chatSyncActivity).active).toBe(false);
    tx.oncomplete?.();

    expect(mocks.chatDB.deleteOfflineChange).toHaveBeenCalledWith("change-1", tx);
    expect(mocks.notificationStore.error).toHaveBeenCalledOnce();
    expect(mocks.notificationStore.warning).toHaveBeenCalledOnce();
    expect(mocks.notificationStore.success).not.toHaveBeenCalled();
    expect(service.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "offlineSyncProcessed" }),
    );
  });

  // contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
  it("does not display a routine success card", async () => {
    const tx = { oncomplete: null as (() => void) | null };
    mocks.chatDB.getTransaction.mockResolvedValue(tx);
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    chatSyncActivity.beginOffline();
    const batchId = beginOfflineSyncBatch(["change-2"]);
    expect(batchId).not.toBeNull();

    await handleOfflineSyncCompleteImpl(service, { batch_id: batchId!, successful_change_ids: ["change-2"], processed: 1, errors: 0, conflicts: 0 });
    tx.oncomplete?.();

    expect(mocks.chatDB.deleteOfflineChange).toHaveBeenCalledWith("change-2", tx);
    expect(mocks.notificationStore.success).not.toHaveBeenCalled();
    expect(mocks.notificationStore.error).not.toHaveBeenCalled();
    expect(mocks.notificationStore.warning).not.toHaveBeenCalled();
  });

  // contract-test: direct surface=gui.web assertions=drafts.sync.version-authoritative
  it("retires a receipt-confirmed stale delete left queued after a tab reload", async () => {
    const tx = { oncomplete: null as (() => void) | null };
    mocks.chatDB.getTransaction.mockResolvedValue(tx);
    const changeId = makeDeferredDraftDeleteId("turn-1", "message-1");
    const pendingRows = new Set([changeId]);
    mocks.chatDB.deleteOfflineChange.mockImplementation(async (id: string) => {
      pendingRows.delete(id);
    });
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    // The direct delete receipt was accepted, but the tab closed before its
    // IndexedDB row removal. A new runtime submits the old versioned intent.
    const batchId = beginOfflineSyncBatch([changeId], [changeId]);
    const receipt = { batch_id: batchId!, successful_change_ids: [],
      processed: 0, errors: 0, conflicts: 1 };

    await handleOfflineSyncCompleteImpl(service, receipt);
    tx.oncomplete?.();
    expect(mocks.chatDB.deleteOfflineChange).toHaveBeenCalledWith(changeId, tx);
    expect(pendingRows.size).toBe(0);
    expect(mocks.notificationStore.warning).not.toHaveBeenCalled();
    expect(service.dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "offlineSyncProcessed", detail: receipt,
    }));
  });

  // contract-test: direct surface=gui.web assertions=drafts.sync.version-authoritative
  it("does not retire a deferred delete when the batch also reports an error", async () => {
    const changeId = makeDeferredDraftDeleteId("turn-2", "message-2");
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    const batchId = beginOfflineSyncBatch([changeId], [changeId]);
    await handleOfflineSyncCompleteImpl(service, { batch_id: batchId!, successful_change_ids: [],
      processed: 0, errors: 1, conflicts: 1 });
    expect(mocks.chatDB.deleteOfflineChange).not.toHaveBeenCalled();
    expect(mocks.notificationStore.error).toHaveBeenCalledOnce();
    expect(mocks.notificationStore.warning).toHaveBeenCalledOnce();
  });
});

describe("handleCacheStatusResponseImpl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activeChatStore.get.mockReturnValue(null);
    vi.stubGlobal(
      "CustomEvent",
      class TestCustomEvent {
        type: string;
        detail: unknown;

        constructor(type: string, init?: CustomEventInit) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    );
  });

  // contract-test: direct surface=gui.web assertions=sync.startup.bounded-phases
  it("keeps sync pending when cache status is cold but server reports chats", () => {
    const service = {
      cachePrimed_FOR_HANDLERS_ONLY: false,
      initialSyncAttempted_FOR_HANDLERS_ONLY: false,
      cacheStatusServerChatCount_FOR_HANDLERS_ONLY: 0,
      attemptInitialSync_FOR_HANDLERS_ONLY: vi.fn(),
      scheduleCacheStatusRetry_FOR_HANDLERS_ONLY: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as ChatSynchronizationService & {
      cacheStatusServerChatCount_FOR_HANDLERS_ONLY: number;
    };

    handleCacheStatusResponseImpl(service, {
      is_primed: false,
      chat_count: 2,
      timestamp: 1778683517,
    });

    expect(service.cacheStatusServerChatCount_FOR_HANDLERS_ONLY).toBe(2);
    expect(mocks.phasedSyncState.markSyncPending).toHaveBeenCalledTimes(1);
    expect(service.scheduleCacheStatusRetry_FOR_HANDLERS_ONLY).toHaveBeenCalledTimes(1);
    expect(service.attemptInitialSync_FOR_HANDLERS_ONLY).not.toHaveBeenCalled();
  });
});

describe("handlePhase1LastChatImpl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activeTeamContext.set({ team: null, teamId: null, epoch: 0 });
    mocks.chatDB.getChat.mockResolvedValue(mocks.existingChat);
    mocks.userDB.getUserProfile.mockResolvedValue({ user_id: "user-1" });
    mocks.chatKeyManager.getKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.decryptWithChatKey.mockImplementation(async (ciphertext: string) => {
      if (ciphertext === "local-encrypted-title") return "Recovered title";
      if (ciphertext === "local-encrypted-icon") return "code";
      if (ciphertext === "local-encrypted-category") return "software";
      return null;
    });
  });

  // contract-test: direct surface=gui.web assertions=teams.collaboration.realtime-team-sync,teams.context.full-switch-local,drafts.persistence.local-first-encrypted
  it("promotes a persisted private Team draft when Phase 1a proves the first message committed", async () => {
    activeTeamContext.set({ team: null, teamId: "team-1", epoch: 3 });
    const localChat = {
      ...mocks.existingChat, chat_id: "team-chat", team_id: "team-1",
      messages_v: 1, draft_v: 2, team_chat_pending_commit: true,
      team_draft_pending_sync: "update", encrypted_draft_md: "member-cipher",
      encrypted_draft_preview: "member-preview",
    } as Chat;
    let persisted = localChat;
    mocks.chatDB.getChat.mockResolvedValue(localChat);
    mocks.chatDB.getRawChat.mockImplementation(async () => persisted);
    mocks.chatDB.addChat.mockImplementation(async (chat) => { persisted = chat; });
    mocks.chatDB.upsertRawChat.mockImplementation(async (chat) => { persisted = chat; });
    mocks.chatDB.setTeamDraftPendingSync.mockImplementation(async (_chatId, _teamId, pending, guard, expected) => {
      if (!guard() || (expected && (persisted.team_draft_pending_sync !== expected.kind ||
        persisted.encrypted_draft_md !== expected.cipher || persisted.draft_v !== expected.version))) return null;
      persisted = { ...persisted, team_draft_pending_sync: pending };
      return persisted;
    });
    const service = { dispatchEvent: vi.fn(), sendUpdateDraft: vi.fn().mockResolvedValue(undefined) } as unknown as ChatSynchronizationService;

    await handlePhase1LastChatImpl(service, {
      chat_id: "team-chat", team_id: "team-1", context_epoch: 3,
      chat_details: { messages_v: 1, draft_v: 0, encrypted_draft_md: null,
        encrypted_draft_preview: null },
      messages: null, recent_chat_metadata: [], phase: "phase1",
    });
    await vi.waitFor(() => expect(service.sendUpdateDraft).toHaveBeenCalledWith(
      "team-chat", "member-cipher", "member-preview", 2,
      { teamId: "team-1", epoch: 3, committed: true },
    ));
    expect(persisted.team_chat_pending_commit).toBe(false);
    expect(persisted.team_draft_pending_sync).toBeUndefined();
  });

  // contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
  it("preserves local encrypted header metadata when Phase 1a payload is partial", async () => {
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;

    await handlePhase1LastChatImpl(service, {
      chat_id: "chat-1",
      chat_details: {
        encrypted_title: null,
        encrypted_icon: null,
        encrypted_category: null,
        encrypted_chat_key: "same-key",
        messages_v: 4,
        title_v: 0,
      },
      messages: null,
      recent_chat_metadata: [],
      phase: "phase1",
    });

    expect(mocks.chatDB.addChat).toHaveBeenCalledWith(
      expect.objectContaining({
        chat_id: "chat-1",
        encrypted_title: "local-encrypted-title",
        encrypted_icon: "local-encrypted-icon",
        encrypted_category: "local-encrypted-category",
      }),
      undefined,
      { isFromSync: true, forceIncomingEncryptedChatKey: false },
    );
    expect(mocks.phasedSyncState.setResumeChatData).toHaveBeenCalledWith(
      expect.objectContaining({ chat_id: "chat-1" }),
      "Recovered title",
      "software",
      "code",
      true,
    );
  });

  // contract-test: direct surface=gui.web assertions=chats.persistence.client-encrypted,chats.local-state.precedence,sync.startup.bounded-phases
  it("notifies the active chat when Phase 1a stores authoritative header metadata", async () => {
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    mocks.activeChatStore.get.mockReturnValue("chat-1");

    await handlePhase1LastChatImpl(service, {
      chat_id: "chat-1",
      chat_details: {
        encrypted_title: "server-encrypted-title",
        encrypted_icon: "server-encrypted-icon",
        encrypted_category: "server-encrypted-category",
        encrypted_chat_key: "same-key",
        messages_v: 4,
        title_v: 2,
        metadata_v: 2,
      },
      messages: null,
      recent_chat_metadata: [],
      phase: "phase1",
    });

    expect(service.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "chatUpdated",
        detail: expect.objectContaining({
          chat_id: "chat-1",
          type: "metadata_updated",
          chat: expect.objectContaining({
            chat_id: "chat-1",
            encrypted_title: "server-encrypted-title",
            encrypted_icon: "server-encrypted-icon",
            encrypted_category: "server-encrypted-category",
          }),
        }),
      }),
    );
  });

  // contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases,sync.phase2.metadata-only
  it("does not persist Phase 1a metadata without encrypted_chat_key", async () => {
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    mocks.chatDB.getChat.mockResolvedValue(null);

    await handlePhase1LastChatImpl(service, {
      chat_id: "keyless-chat",
      chat_details: {
        encrypted_title: "server-title",
        encrypted_icon: "server-icon",
        encrypted_category: "server-category",
        messages_v: 2,
        title_v: 1,
      },
      messages: null,
      recent_chat_metadata: [
        {
          id: "keyless-recent",
          encrypted_title: "recent-title",
          encrypted_icon: "recent-icon",
          encrypted_category: "recent-category",
          messages_v: 1,
          title_v: 1,
        },
      ],
      phase: "phase1",
    });

    expect(mocks.chatDB.addChat).not.toHaveBeenCalled();
    expect(mocks.chatListCache.upsertChat).not.toHaveBeenCalled();
    expect(mocks.phasedSyncState.setRecentChats).toHaveBeenCalledWith([]);
  });

  // contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases,sync.phase2.metadata-only
  it("preserves Phase 1a metadata without server key when a local key exists", async () => {
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    mocks.chatDB.getChat.mockResolvedValue({
      ...mocks.existingChat,
      chat_id: "local-keyed-chat",
      encrypted_chat_key: "local-key",
    });

    await handlePhase1LastChatImpl(service, {
      chat_id: "local-keyed-chat",
      chat_details: {
        encrypted_title: "server-title",
        encrypted_icon: "server-icon",
        encrypted_category: "server-category",
        messages_v: 2,
        title_v: 1,
      },
      messages: null,
      recent_chat_metadata: [],
      phase: "phase1",
    });

    expect(mocks.chatDB.addChat).toHaveBeenCalledWith(
      expect.objectContaining({
        chat_id: "local-keyed-chat",
        encrypted_chat_key: "local-key",
      }),
      undefined,
      { isFromSync: true, forceIncomingEncryptedChatKey: false },
    );
    expect(mocks.phasedSyncState.setResumeChatData).toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases,sync.phase2.metadata-only
  it("does not promote a recent chat to resume data when last chat is keyless", async () => {
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    mocks.chatDB.getChat.mockResolvedValue(null);

    await handlePhase1LastChatImpl(service, {
      chat_id: "keyless-last",
      chat_details: {
        encrypted_title: "last-title",
        encrypted_icon: "last-icon",
        encrypted_category: "last-category",
        messages_v: 2,
        title_v: 1,
      },
      messages: null,
      recent_chat_metadata: [
        {
          id: "valid-recent",
          encrypted_title: "recent-title",
          encrypted_chat_key: "recent-key",
          encrypted_icon: "recent-icon",
          encrypted_category: "recent-category",
          messages_v: 1,
          title_v: 1,
        },
      ],
      phase: "phase1",
    });

    expect(mocks.chatDB.addChat).toHaveBeenCalledTimes(1);
    expect(mocks.chatDB.addChat).toHaveBeenCalledWith(
      expect.objectContaining({ chat_id: "valid-recent" }),
      undefined,
      { isFromSync: true, forceIncomingEncryptedChatKey: false },
    );
    expect(mocks.phasedSyncState.setResumeChatData).not.toHaveBeenCalled();
  });
});

describe("handleChatContentBatchResponseImpl", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      "CustomEvent",
      class TestCustomEvent {
        type: string;
        detail: unknown;

        constructor(type: string, init?: CustomEventInit) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    );
    mocks.chatDB.batchSaveMessages.mockResolvedValue(undefined);
    // The reply is new to this device (not stored before the batch).
    mocks.chatDB.getMessage.mockResolvedValue(null);
    mocks.chatDB.saveChatCompressionCheckpoint.mockResolvedValue(undefined);
    mocks.chatDB.updateChat.mockResolvedValue(undefined);
    mocks.chatDB.getMessageCountForChat.mockResolvedValue(1);
  });

  // contract-test: supporting surface=gui.web assertions=sync.startup.bounded-phases
  it("upserts the updated chat shell into the global chat-list cache", async () => {
    const service = { dispatchEvent: vi.fn() } as unknown as ChatSynchronizationService;
    const existingChat = {
      ...mocks.existingChat,
      chat_id: "chat-batch-1",
      is_sub_chat: true,
      messages_v: 0,
      updated_at: 200,
      last_edited_overall_timestamp: 200,
    };
    mocks.chatDB.getChat.mockResolvedValue(existingChat);

    await handleChatContentBatchResponseImpl(service, {
      messages_by_chat_id: {
        "chat-batch-1": [
          {
            message_id: "message-1",
            chat_id: "chat-batch-1",
            role: "assistant",
            created_at: 300,
            encrypted_content: "",
          },
        ],
      },
      versions_by_chat_id: {
        "chat-batch-1": { messages_v: 6, server_message_count: 1 },
      },
    });

    expect(mocks.chatDB.batchSaveMessages).toHaveBeenCalledWith([
      expect.objectContaining({
        message_id: "message-1",
        chat_id: "chat-batch-1",
      }),
    ]);
    expect(mocks.chatDB.updateChat).toHaveBeenCalledWith(
      expect.objectContaining({
        chat_id: "chat-batch-1",
        messages_v: 6,
      }),
    );
    expect(mocks.chatListCache.upsertChat).toHaveBeenCalledWith(
      expect.objectContaining({
        chat_id: "chat-batch-1",
        messages_v: 6,
      }),
    );
    expect(service.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({
          chat_id: "chat-batch-1",
          messagesUpdated: true,
          chat: expect.objectContaining({
            chat_id: "chat-batch-1",
            messages_v: 6,
          }),
        }),
      }),
    );
  });
});
