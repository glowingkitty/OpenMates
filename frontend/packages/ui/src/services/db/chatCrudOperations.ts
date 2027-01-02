// frontend/packages/ui/src/services/db/chatCrudOperations.ts
// Handles chat CRUD operations for the ChatDatabase class.
// These operations are extracted from db.ts for better code organization.
//
// This module contains:
// - Chat creation, retrieval, update, deletion
// - Chat encryption/decryption for storage
// - Draft operations (save, create, clear)
// - Batch chat operations

import { invalidateOpenedHistory } from "./openedHistoryStorage";
import { isDeletedChat } from "../deletedMessages";
import type { Chat, Message, TiptapJSON } from "../../types/chat";
import { isDraftOnlyChatSurface } from "../../utils/chatDraftState";
import {
  encryptChatKeyWithMasterKey,
  decryptChatKeyWithMasterKey,
} from "../cryptoService";
import {
  chatKeyManager,
  computeKeyFingerprint,
} from "../encryption/ChatKeyManager";
import { unwrapAnonymousChatKey } from "../anonymousChatKeyWrapping";
import { chatKeysEqual } from "../chatKeyConsistency";
import { get } from "svelte/store";
import { forcedLogoutInProgress, isLoggingOut } from "../../stores/signupState";
import { isPublicChat } from "../../demo_chats/convertToChat";
import { isAnonymousChatId } from "../anonymousChatIds";
import { wrapTeamChatKey } from "../teamService";
import { invalidateRecentChatWindow } from "../recentChatWindowCache";
import { getWorkspaceCacheEpoch } from "../workspaceCacheLifecycle";
import { computeSHA256 } from "../../message_parsing/utils";
import { chatRowDecisions } from "./chatRowDecisions";

/** Assigns a Rust merge decision's patch onto `row` (keys in `undefinedKeys` become `undefined`). */
function applyRowPatch<T extends object>(
  row: T,
  decision: { patch: Record<string, unknown>; undefinedKeys: string[] },
): T {
  Object.assign(row, decision.patch);
  for (const key of decision.undefinedKeys) (row as Record<string, unknown>)[key] = undefined;
  return row;
}
import { rewriteChatRow } from "./chatRowRewrite";

// Type for ChatDatabase instance to avoid circular import
// Only includes properties/methods needed by this module.
// NOTE: getChatKey/setChatKey/clearChatKey have been removed — use chatKeyManager directly.
interface ChatDatabaseInstance {
  db: IDBDatabase | null;
  CHATS_STORE_NAME: string;
  init(): Promise<void>;
  getTransaction(
    storeNames: string | string[],
    mode: IDBTransactionMode,
  ): Promise<IDBTransaction>;

  // Chat retrieval (for IDB integrity checks)
  getChat(chatId: string, transaction?: IDBTransaction): Promise<Chat | null>;
  getRawChat(chatId: string, transaction?: IDBTransaction): Promise<Chat | null>;
}

// Store name constant for messages (needed for deleteChat)
const MESSAGES_STORE_NAME = "messages";
const EMBEDS_STORE_NAME = "embeds";
const EMBED_KEYS_STORE_NAME = "embed_keys";
const MAX_INFERRED_DELETE_EMBEDS = 100;
const MAX_INFERRED_DELETE_PENDING_PROBE = 256;
const MAX_INFERRED_DELETE_KEYS_PER_EMBED = 100;

/**
 * Apply Phase 2's inferred absence only when the same IndexedDB transaction
 * proves there is no sealed turn awaiting a canonical acknowledgement.
 * Explicit server tombstones use deleteChat instead. The four stores share one
 * transaction, so a new journal/head cannot arrive between the guard and
 * cleanup. Admission limits retain the local chat when absence is uncertain.
 */
export async function deleteChatIfNoPendingTurn(
  dbInstance: ChatDatabaseInstance,
  chatId: string,
): Promise<{ deleted: boolean; deletedEmbedIds: string[] }> {
  return deleteChatConditionally(dbInstance, chatId, false);
}

/**
 * A stale empty-editor cleanup must never delete a newly committed first turn.
 * `expectedDraftVersion` (reconnect stale-draft reconciliation) additionally
 * keeps the shell unless its stored draft_v is still exactly that version, so a
 * draft edited after the server was asked survives.
 */
export async function deleteDraftOnlyChat(
  dbInstance: ChatDatabaseInstance,
  chatId: string,
  expectedDraftVersion?: number,
): Promise<{ deleted: boolean; deletedEmbedIds: string[] }> {
  return deleteChatConditionally(dbInstance, chatId, true, undefined, expectedDraftVersion);
}

export interface EmptyCallLocalDeletionGuard {
  callId: string | null;
  expectedMessagesVersion: number;
  isCurrent: () => boolean;
}

/** Prove lifecycle ciphertext before the lock, then compare it again atomically. */
export async function deleteEmptyVoiceCallChat(
  dbInstance: ChatDatabaseInstance, chatId: string, guard: EmptyCallLocalDeletionGuard,
): Promise<{ deleted: boolean; deletedEmbedIds: string[] }> {
  await dbInstance.init();
  if (!guard.isCurrent()) return { deleted: false, deletedEmbedIds: [] };
  const tx = await dbInstance.getTransaction([dbInstance.CHATS_STORE_NAME, MESSAGES_STORE_NAME], 'readonly');
  const header = tx.objectStore(dbInstance.CHATS_STORE_NAME).get(chatId);
  const originalChat = new Promise<Chat | undefined>((resolve, reject) => {
    header.onsuccess = () => resolve(header.result); header.onerror = () => reject(header.error);
  });
  const request = tx.objectStore(MESSAGES_STORE_NAME).index('chat_id').getAll(chatId, 3);
  const rowsPromise = new Promise<Message[]>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  const [rows, expectedChat] = await Promise.all([rowsPromise, originalChat]);
  if (!expectedChat) return {deleted:false,deletedEmbedIds:[]};
  const { parseVoiceCallHistoryEvent, voiceCallLifecycleMessageId } = await import('../voiceCallLifecycleEvent');
  const expected = guard.callId === null ? [] : ['started', 'ended'].map(action =>
    voiceCallLifecycleMessageId(guard.callId!, action as 'started' | 'ended'));
  if (rows.length !== expected.length) return { deleted: false, deletedEmbedIds: [] };
  const ciphertexts = new Map<string, string>();
  if (rows.length) {
    const key = await chatKeyManager.getKey(chatId);
    if (!key) return { deleted: false, deletedEmbedIds: [] };
    const { decryptWithChatKey } = await import('../encryption/MessageEncryptor');
    for (const row of rows) {
      if (!row.encrypted_content || !expected.includes(row.message_id) || ciphertexts.has(row.message_id))
        return { deleted: false, deletedEmbedIds: [] };
      const event = parseVoiceCallHistoryEvent(await decryptWithChatKey(row.encrypted_content, key) ?? '');
      if (!event || event.call_id !== guard.callId || (event.action !== 'started' && event.action !== 'ended') || voiceCallLifecycleMessageId(event.call_id, event.action) !== row.message_id)
        return { deleted: false, deletedEmbedIds: [] };
      ciphertexts.set(row.message_id, row.encrypted_content);
    }
  }
  return deleteChatConditionally(dbInstance, chatId, true, { ...guard, ciphertexts, expectedChat });
}

/** The same rows the resend after a reconnect picks up; call rows have their own outbox. */
function waitsToBeSent(row: Message & { call_persistence_v1?: unknown }): boolean {
  return row.role === "user" && !row.call_persistence_v1 &&
    (row.status === "sending" || row.status === "waiting_for_internet");
}

const EMPTY_CALL_ARTIFACT_STORES = ['chat_compression_checkpoints', 'message_highlights', 'code_run_outputs', 'notebook_run_outputs', 'pending_og_metadata_updates'];
const EMPTY_CALL_QUEUE_STORES = ['pending_sync_changes', 'pending_embed_operations', 'pending_embed_share_updates'];

async function deleteChatConditionally(
  dbInstance: ChatDatabaseInstance,
  chatId: string,
  requireDraftOnly: boolean,
  emptyCall?: EmptyCallLocalDeletionGuard & { ciphertexts: Map<string, string>; expectedChat: Chat },
  expectedDraftVersion?: number,
): Promise<{ deleted: boolean; deletedEmbedIds: string[] }> {
  await dbInstance.init();
  const hashedChatId = await computeSHA256(chatId);
  // Crypto is asynchronous. Prepare hashed embed IDs before opening the write
  // transaction, then verify these exact heads again under its store lock.
  const candidateTx = await dbInstance.getTransaction(EMBEDS_STORE_NAME, "readonly");
  const candidateRequest = candidateTx.objectStore(EMBEDS_STORE_NAME)
    .index("hashed_chat_id").getAll(hashedChatId, MAX_INFERRED_DELETE_EMBEDS + 1);
  const candidates = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
    candidateRequest.onsuccess = () => resolve(candidateRequest.result as Array<Record<string, unknown>>);
    candidateRequest.onerror = () => reject(candidateRequest.error);
  });
  if ((emptyCall && candidates.length > 0) || candidates.length > MAX_INFERRED_DELETE_EMBEDS ||
      candidates.some((head) => typeof head.embed_id !== "string" ||
        typeof head.contentRef !== "string")) {
    return { deleted: false, deletedEmbedIds: [] };
  }
  const candidatesByRef = new Map<string, { head: Record<string, unknown>; hash: string }>();
  for (const head of candidates) {
    candidatesByRef.set(head.contentRef as string, {
      head, hash: await computeSHA256(head.embed_id as string),
    });
  }

  const tx = await dbInstance.getTransaction(
    [dbInstance.CHATS_STORE_NAME, MESSAGES_STORE_NAME, EMBEDS_STORE_NAME, EMBED_KEYS_STORE_NAME,
      ...(emptyCall ? [...EMPTY_CALL_ARTIFACT_STORES, ...EMPTY_CALL_QUEUE_STORES] : [])],
    "readwrite",
  );
  const messages = tx.objectStore(MESSAGES_STORE_NAME);
  const chats = tx.objectStore(dbInstance.CHATS_STORE_NAME);
  const embeds = tx.objectStore(EMBEDS_STORE_NAME);
  const keys = tx.objectStore(EMBED_KEYS_STORE_NAME);
  return new Promise((resolve, reject) => {
    let deleted = false;
    let scanned = 0;
    const deletedEmbedIds: string[] = [];
    const headsToDelete: string[] = [];
    const keysToDelete: string[] = [];
    tx.oncomplete = () => {
      if (deleted) invalidateRecentChatWindow(chatId, 'delete');
      resolve({ deleted, deletedEmbedIds });
    };
    tx.onerror = () => reject(tx.error ?? new Error("Inferred chat deletion failed"));
    tx.onabort = () => reject(tx.error ?? new Error("Inferred chat deletion aborted"));

    const pending = messages.index("pending_turn_created_at_message_id").openCursor(
      IDBKeyRange.bound([1, 0, ""], [1, Number.MAX_SAFE_INTEGER, "\uffff"]),
    );
    pending.onerror = () => tx.abort();
    pending.onsuccess = () => {
      const cursor = pending.result;
      if (!cursor) {
        if (requireDraftOnly) verifyDraftShell();
        else verifyNothingWaits();
        return;
      }
      const row = cursor.value as Message & Record<string, unknown>;
      if (row.chat_id === chatId &&
          typeof row.pending_encrypted_turn_preflight_v1 === "string" &&
          row.pending_encrypted_turn_preflight_v1.length > 0) return;
      if (++scanned >= MAX_INFERRED_DELETE_PENDING_PROBE) return;
      cursor.continue();
    };

    // The sealed journal is written some time after the person's message. A reload
    // in between leaves only the message, and the resend still has to send it.
    // Sending ends in every case with another status, and a chat that was deleted
    // on another device is reported as deleted and never comes through here.
    function verifyNothingWaits(): void {
      const request = messages.index("chat_id").openCursor(IDBKeyRange.only(chatId));
      request.onerror = () => tx.abort();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { verifyHeads(); return; }
        if (waitsToBeSent(cursor.value as Message)) return;
        cursor.continue();
      };
    }

    function verifyDraftShell(): void {
      const request = chats.get(chatId);
      request.onerror = () => tx.abort();
      request.onsuccess = () => {
        const chat = request.result as Chat | undefined;
        if (emptyCall) {
          if (!chat || !emptyCall.isCurrent() || chat.messages_v !== emptyCall.expectedMessagesVersion ||
              chat.user_id !== emptyCall.expectedChat.user_id || chat.encrypted_chat_key !== emptyCall.expectedChat.encrypted_chat_key ||
              chat.created_at !== emptyCall.expectedChat.created_at ||
              chat.team_id || chat.chat_visibility === 'direct' || chat.is_incognito || chat.is_anonymous ||
              chat.pinned || chat.is_shared || (chat as Chat & {title_is_manual?:boolean}).title_is_manual ||
              chat.encrypted_title || chat.title || chat.encrypted_chat_summary || chat.chat_summary ||
              (chat.title_v ?? 0) > 0 || chat.encrypted_category || chat.category || chat.encrypted_icon || chat.icon ||
              chat.message_window_has_more_before || chat.embed_window_has_more_before ||
              (chat.draft_v ?? 0) !== 0 || chat.encrypted_draft_md || chat.encrypted_draft_preview) return;
        } else if (!isDraftOnlyChatSurface(chat, true) ||
            (expectedDraftVersion !== undefined && (chat.draft_v ?? 0) !== expectedDraftVersion)) return;
        // Header and first-message writes are separate transactions. Either
        // one establishes that an empty-editor cleanup no longer owns the row.
        const messageRequest = messages.index("chat_id").openCursor(IDBKeyRange.only(chatId));
        messageRequest.onerror = () => tx.abort();
        const seen = new Set<string>();
        messageRequest.onsuccess = () => {
          const cursor = messageRequest.result;
          if (!cursor) {
            if (!emptyCall || seen.size === emptyCall.ciphertexts.size) verifyHeads();
            return;
          }
          if (!emptyCall) return;
          const row = cursor.value as Message & Record<string, unknown>;
          const outbox = row.call_persistence_v1 as {entries?: unknown[]; typed_pending?: boolean} | undefined;
          if (row.role !== 'system' || row.status !== 'synced' || row.encrypted_content !== emptyCall.ciphertexts.get(row.message_id) ||
              row.pending_turn_preflight_v1 || row.pending_encrypted_turn_preflight_v1 || row.pending_encrypted_embed_bundle_v1 ||
              outbox?.typed_pending || outbox?.entries?.length) return;
          seen.add(row.message_id); cursor.continue();
        };
      };
    }

    function verifyHeads(): void {
      const request = embeds.index("hashed_chat_id")
        .getAll(hashedChatId, MAX_INFERRED_DELETE_EMBEDS + 1);
      request.onerror = () => tx.abort();
      request.onsuccess = () => {
        const current = request.result as Array<Record<string, unknown>>;
        if (current.length !== candidatesByRef.size) return;
        for (const head of current) {
          const prepared = candidatesByRef.get(String(head.contentRef));
          if (!prepared || head.embed_id !== prepared.head.embed_id ||
              head.encrypted_content !== prepared.head.encrypted_content ||
              head.version_number !== prepared.head.version_number ||
              head.hashed_chat_id !== hashedChatId) return;
        }
        inspectKeys(current, 0);
      };
    }

    function inspectKeys(current: Array<Record<string, unknown>>, index: number): void {
      if (index === current.length) { deleteChatAndMessages(); return; }
      const head = current[index];
      const prepared = candidatesByRef.get(String(head.contentRef));
      if (!prepared) return;
      const request = keys.index("hashed_embed_id")
        .getAll(prepared.hash, MAX_INFERRED_DELETE_KEYS_PER_EMBED + 1);
      request.onerror = () => tx.abort();
      request.onsuccess = () => {
        const wrappers = request.result as Array<Record<string, unknown>>;
        if (wrappers.length > MAX_INFERRED_DELETE_KEYS_PER_EMBED ||
            wrappers.some((wrapper) => typeof wrapper.id !== "string")) return;
        const shared = wrappers.some((wrapper) => wrapper.key_type === "chat" &&
          typeof wrapper.hashed_chat_id === "string" &&
          wrapper.hashed_chat_id !== hashedChatId);
        if (shared) {
          for (const wrapper of wrappers) {
            if (wrapper.key_type === "chat" && wrapper.hashed_chat_id === hashedChatId)
              keysToDelete.push(wrapper.id as string);
          }
        } else {
          headsToDelete.push(head.contentRef as string);
          for (const wrapper of wrappers) keysToDelete.push(wrapper.id as string);
          deletedEmbedIds.push(head.embed_id as string);
        }
        inspectKeys(current, index + 1);
      };
    }

    function deleteChatAndMessages(): void {
      if (emptyCall) { verifyExtraStore(0); return; }
      performDeletion();
    }

    function verifyExtraStore(index: number): void {
      const stores = [...EMPTY_CALL_ARTIFACT_STORES, ...EMPTY_CALL_QUEUE_STORES, EMBED_KEYS_STORE_NAME];
      if (index === stores.length) { if (emptyCall!.isCurrent()) performDeletion(); return; }
      const name = stores[index];
      const store = tx.objectStore(name);
      // Unknown-scope queued changes conservatively retain this shell.
      const request = EMPTY_CALL_QUEUE_STORES.includes(name) ? store.count()
        : store.index(name === EMBED_KEYS_STORE_NAME ? 'hashed_chat_id' : 'chat_id')
          .count(name === EMBED_KEYS_STORE_NAME ? hashedChatId : chatId);
      request.onerror = () => tx.abort();
      request.onsuccess = () => { if (request.result === 0) verifyExtraStore(index + 1); };
    }

    function performDeletion(): void {
      for (const contentRef of headsToDelete) embeds.delete(contentRef);
      for (const id of keysToDelete) keys.delete(id);
      chats.delete(chatId);
      invalidateOpenedHistory(tx, chatId);
      const cursorRequest = messages.index("chat_id").openCursor(IDBKeyRange.only(chatId));
      cursorRequest.onerror = () => tx.abort();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) { deleted = true; return; }
        cursor.delete();
        cursor.continue();
      };
    }
  });
}

const SHARED_CHAT_KEY_SOURCES = new Set(["share_link", "shared_storage"]);

function isSharedChatKeySource(chatId: string): boolean {
  const provenance = chatKeyManager.getProvenance(chatId);
  return provenance ? SHARED_CHAT_KEY_SOURCES.has(provenance.source) : false;
}

async function unwrapPersistedChatKey(
  teamId: string | null | undefined,
  chatId: string,
  encryptedChatKey: string,
  visibility?: string | null,
): Promise<Uint8Array | null> {
  if (!teamId) return decryptChatKeyWithMasterKey(encryptedChatKey);
  try {
    const { unwrapTeamOrDirectChatKey } = await import("../directChatService");
    return await unwrapTeamOrDirectChatKey(teamId, chatId, encryptedChatKey, visibility);
  } catch (error) {
    console.error(
      `[ChatDatabase] Failed to unwrap Team chat key for team ${teamId}`,
      error,
    );
    return null;
  }
}

async function wrapPersistedChatKey(
  teamId: string | null | undefined,
  chatKey: Uint8Array,
  visibility?: string | null,
): Promise<string | null> {
  if (visibility === 'direct') throw new Error('Direct chat keys must retain their participant envelope');
  return teamId
    ? wrapTeamChatKey(teamId, chatKey)
    : encryptChatKeyWithMasterKey(chatKey);
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Append a rejected encrypted_chat_key blob to a chat's candidate_encrypted_keys array in IDB.
 * Deduplicates by value and enforces MAX_CANDIDATE_KEYS (oldest entry dropped when full).
 * Called whenever injectKey() rejects a conflicting key so the blob isn't lost forever.
 */
export async function addCandidateKey(
  dbInstance: ChatDatabaseInstance,
  chatId: string,
  encryptedKeyBlob: string,
  stillCurrent: () => boolean = () => true,
): Promise<void> {
  const epoch = getWorkspaceCacheEpoch();
  const isCurrent = () => epoch === getWorkspaceCacheEpoch() && stillCurrent();
  try {
    if (!isCurrent()) return;
    const chat = await dbInstance.getRawChat(chatId);
    if (!chat || !isCurrent()) return;

    const decisions = await chatRowDecisions();
    if (!isCurrent()) return;
    const updated = await decisions.candidateKeys(chat.candidate_encrypted_keys, encryptedKeyBlob);
    if (!updated || !isCurrent()) return;
    // Use a minimal update object — only touch the candidate_encrypted_keys field
    const transaction = await dbInstance.getTransaction(
      dbInstance.CHATS_STORE_NAME,
      "readwrite",
    );
    const store = transaction.objectStore(dbInstance.CHATS_STORE_NAME);
    if (!isCurrent()) return;
    store.put({ ...chat, candidate_encrypted_keys: updated });
  } catch (err) {
    console.warn(
      `[ChatDatabase] Failed to persist candidate key for chat ${chatId}:`,
      err,
    );
  }
}

/**
 * Extract title from TipTap JSON content (first line of text)
 */
function _extractTitleFromContent(content: TiptapJSON): string {
  if (!content) return "";
  try {
    const firstTextNode = content.content?.[0]?.content?.[0];
    if (
      firstTextNode?.type === "text" &&
      typeof firstTextNode.text === "string"
    ) {
      return (
        firstTextNode.text.slice(0, 50) +
        (firstTextNode.text.length > 50 ? "..." : "")
      );
    }
  } catch (error) {
    console.error("[ChatDatabase] Error extracting title from content:", error);
  }
  return "";
}

// ============================================================================
// CHAT ENCRYPTION/DECRYPTION
// ============================================================================

/**
 * Encrypt chat data before storing in IndexedDB
 * EXCEPTION: Public chats (chat_id starting with 'demo-' or 'legal-') are NOT encrypted
 * since they contain public template content that's the same for all users
 *
 * CRITICAL: This function is now async because encryptChatKeyWithMasterKey is async.
 * All callers must await this function to prevent storing Promises in IndexedDB.
 */
export async function encryptChatForStorage(
  dbInstance: ChatDatabaseInstance,
  chat: Chat,
  options?: {
    isFromSync?: boolean;
    forceIncomingEncryptedChatKey?: boolean;
    prepareForcedRotation?: (key: Uint8Array) => void;
  },
  persistedChat?: Chat | null,
): Promise<Chat> {
  // Skip encryption entirely for public chats (demo + legal) - they're public content
  // Add null check to prevent TypeError when chat.chat_id is undefined
  if (
    chat.chat_id &&
    (chat.chat_id.startsWith("demo-") || chat.chat_id.startsWith("legal-"))
  ) {
    console.debug(
      `[ChatDatabase] Skipping encryption for public chat: ${chat.chat_id}`,
    );
    return { ...chat }; // Return as-is without encryption
  }

  const encryptedChat = { ...chat };

  // Title is already encrypted in the chat object (encrypted_title field)
  // No need to encrypt again - just ensure it's properly set
  if (chat.encrypted_title) {
    encryptedChat.encrypted_title = chat.encrypted_title;
  }

  // Icon is already encrypted in the chat object (encrypted_icon field)
  // No need to encrypt again - just ensure it's properly set
  if (chat.encrypted_icon) {
    encryptedChat.encrypted_icon = chat.encrypted_icon;
  }

  // Category is already encrypted in the chat object (encrypted_category field)
  // No need to encrypt again - just ensure it's properly set
  if (chat.encrypted_category) {
    encryptedChat.encrypted_category = chat.encrypted_category;
  }

  // Handle chat-specific encryption key
  // CRITICAL: If chat already has encrypted_chat_key from server, decrypt and cache it
  // Only generate new key if this is a brand new chat without a key
  // Add null check for chat.chat_id to prevent errors
  if (!chat.chat_id) {
    console.error("[ChatDatabase] Cannot encrypt chat - chat_id is undefined");
    return encryptedChat;
  }

  const epoch = getWorkspaceCacheEpoch();
  const isCurrentKeyScope = () => epoch === getWorkspaceCacheEpoch();
  const assertCurrentKeyScope = () => {
    if (!isCurrentKeyScope()) throw new Error("Chat key scope changed during write preparation");
  };
  const preservePreviousWrapper = async (retained: Chat) => {
    const wrapper = retained.encrypted_chat_key;
    if (!wrapper) return;
    if (options?.prepareForcedRotation) {
      const decisions = await chatRowDecisions();
      assertCurrentKeyScope();
      const candidates = await decisions.candidateKeys(retained.candidate_encrypted_keys, wrapper);
      assertCurrentKeyScope();
      encryptedChat.candidate_encrypted_keys = candidates ?? retained.candidate_encrypted_keys;
    } else {
      await addCandidateKey(dbInstance, chat.chat_id, wrapper, isCurrentKeyScope);
      assertCurrentKeyScope();
    }
  };

  const acceptForcedRotation = (key: Uint8Array) => {
    if (options?.prepareForcedRotation) {
      options.prepareForcedRotation(key);
    } else {
      chatKeyManager.injectKey(chat.chat_id, key, "server_sync", true);
    }
  };

  // Step 1: check ChatKeyManager (single source of truth)
  let chatKey = chatKeyManager.getKeySync(chat.chat_id);

  if (!chatKey && chat.is_anonymous && chat.anonymous_encrypted_chat_key) {
    const anonymousKey = await unwrapAnonymousChatKey(chat.anonymous_encrypted_chat_key);
    assertCurrentKeyScope();
    if (anonymousKey) {
      chatKeyManager.injectKey(chat.chat_id, anonymousKey, "anonymous_session");
      chatKey = anonymousKey;
    }
  }

  // A cold cache still has an authoritative local wrapper. Read it before
  // accepting an incoming one so the existing conflict guard applies.
  if (!chatKey && chat.encrypted_chat_key) {
    if (persistedChat === undefined) persistedChat = await dbInstance.getRawChat(chat.chat_id);
    assertCurrentKeyScope();
    const localWrapper = persistedChat?.encrypted_chat_key;
    if (persistedChat && localWrapper && localWrapper !== chat.encrypted_chat_key) {
      const localKey = await unwrapPersistedChatKey(
        persistedChat.team_id, chat.chat_id, localWrapper, persistedChat.chat_visibility,
      );
      assertCurrentKeyScope();
      if (!localKey && !options?.forceIncomingEncryptedChatKey) {
        throw new Error("Cannot verify an incoming replacement for a persisted chat key");
      }
      if (localKey) {
        chatKeyManager.injectKey(chat.chat_id, localKey, "master_key");
        assertCurrentKeyScope();
        chatKey = chatKeyManager.getKeySync(chat.chat_id) ?? localKey;
      }
    }
  }

  // If sync provides a key while a different key is already cached, do not
  // store the incoming key beside locally encrypted fields. The caller must
  // explicitly clear/reload ChatKeyManager before accepting a server key change.
  if (chatKey && chat.encrypted_chat_key) {
    const incomingKey = await unwrapPersistedChatKey(
      chat.team_id,
      chat.chat_id,
      chat.encrypted_chat_key,
      chat.chat_visibility,
    );
    assertCurrentKeyScope();
    if (incomingKey) {
      if (!chatKeysEqual(chatKey, incomingKey)) {
        const existingChat = persistedChat === undefined
          ? await dbInstance.getRawChat(chat.chat_id) : persistedChat;
        assertCurrentKeyScope();
        if (options?.forceIncomingEncryptedChatKey) {
          if (existingChat) await preservePreviousWrapper(existingChat);
          assertCurrentKeyScope();
          acceptForcedRotation(incomingKey);
          chatKey = incomingKey;
          encryptedChat.encrypted_chat_key = chat.encrypted_chat_key;
          console.warn(
            `[ChatDatabase] Accepting authoritative server encrypted_chat_key for chat ${chat.chat_id}; ` +
              `previous local key was preserved as a candidate`,
          );
        } else {
          addCandidateKey(
            dbInstance,
            chat.chat_id,
            chat.encrypted_chat_key,
          ).catch(() => {});
          encryptedChat.encrypted_chat_key =
            existingChat?.encrypted_chat_key ??
            (await wrapPersistedChatKey(chat.team_id, chatKey, chat.chat_visibility));
          console.warn(
            `[ChatDatabase] Refusing to persist conflicting encrypted_chat_key for chat ${chat.chat_id}; ` +
              `cached key remains authoritative until sync explicitly reloads the server key`,
          );
        }
      }
    } else {
      const retained = persistedChat === undefined
        ? await dbInstance.getRawChat(chat.chat_id) : persistedChat;
      assertCurrentKeyScope();
      if (retained && retained.encrypted_chat_key === chat.encrypted_chat_key && options?.isFromSync) {
        return { ...retained };
      }
      throw new Error("Incoming chat key could not be unwrapped");
    }
  }

  // Step 2: server-provided encrypted_chat_key on the incoming chat object
  if (!chatKey && chat.encrypted_chat_key) {
    const candidateKey = await unwrapPersistedChatKey(
      chat.team_id,
      chat.chat_id,
      chat.encrypted_chat_key,
      chat.chat_visibility,
    );
    assertCurrentKeyScope();
    if (candidateKey) {
      if (options?.forceIncomingEncryptedChatKey && persistedChat?.encrypted_chat_key
        && persistedChat.encrypted_chat_key !== chat.encrypted_chat_key) {
        await preservePreviousWrapper(persistedChat);
        assertCurrentKeyScope();
      }
      let accepted = true;
      if (options?.forceIncomingEncryptedChatKey) acceptForcedRotation(candidateKey);
      else accepted = chatKeyManager.injectKey(chat.chat_id, candidateKey, "master_key");
      if (accepted) {
        chatKey = candidateKey;
        encryptedChat.encrypted_chat_key = chat.encrypted_chat_key;
      }
      // If rejected: save the conflicting blob as a candidate so tryDecryptWithCandidates
      // can recover it later if the local key turns out to be the wrong one.
      if (!accepted) {
        void addCandidateKey(dbInstance, chat.chat_id, chat.encrypted_chat_key);
        if (persistedChat?.encrypted_chat_key) return { ...persistedChat };
        throw new Error("Incoming chat key conflicts with the current key");
      }
    } else {
      if (persistedChat && persistedChat.encrypted_chat_key === chat.encrypted_chat_key && options?.isFromSync) {
        return { ...persistedChat };
      }
      throw new Error(chat.team_id
        ? "incoming Team chat key could not be unwrapped"
        : "Incoming chat key could not be unwrapped");
    }
  }

  // Step 3: IDB integrity check — the chat object may lack the key but IDB already holds it
  let existingChatWithoutKey: Chat | null = null;
  if (!chatKey) {
    const existingChat = persistedChat === undefined
      ? await dbInstance.getRawChat(chat.chat_id) : persistedChat;
    assertCurrentKeyScope();
    existingChatWithoutKey = existingChat;
    if (existingChat?.encrypted_chat_key) {
      chatKey = await unwrapPersistedChatKey(
        existingChat.team_id ?? chat.team_id,
        chat.chat_id,
        existingChat.encrypted_chat_key,
        existingChat.chat_visibility ?? chat.chat_visibility,
      );
      assertCurrentKeyScope();
      if (chatKey) {
        chatKeyManager.injectKey(chat.chat_id, chatKey, "master_key");
        encryptedChat.encrypted_chat_key = existingChat.encrypted_chat_key;
        console.info(
          `[ChatDatabase] Recovered existing encrypted_chat_key from IDB for chat ${chat.chat_id}`,
        );
      } else if (existingChat.team_id ?? chat.team_id) {
        if (options?.isFromSync) return encryptedChat;
        throw new Error(
          `[ChatDatabase] Cannot save Team chat ${chat.chat_id}: persisted Team chat key could not be unwrapped`,
        );
      }
    }
  }

  // Step 4: genuinely new chat — create key through ChatKeyManager (single source of truth)
  // CRITICAL GUARD: During sync (isFromSync=true), NEVER create a new key for a chat.
  // Creating a new random key for a synced chat overwrites the original key and makes
  // all existing messages permanently undecryptable (the original key is lost).
  // This was the root cause of OPE-314-class decryption failures after logout/login.
  if (!chatKey) {
    if (chat.chat_visibility === 'direct' || /^OMDM[12]\./.test(chat.encrypted_chat_key ?? '')) {
      throw new Error(`Cannot create or replace the key for direct chat ${chat.chat_id}`);
    }
    if (chat.is_anonymous) {
      throw new Error(
        `[ChatDatabase] Cannot save anonymous chat ${chat.chat_id}: anonymous chat key is unavailable`,
      );
    }
    if (options?.isFromSync) {
      if (!(await (await chatRowDecisions()).keylessDraftOnly(chat as unknown as Record<string, unknown>, existingChatWithoutKey as unknown as Record<string, unknown> | null))) {
        console.error(
          `[ChatDatabase] ⚠️ SYNC GUARD: No chat key available for synced chat ${chat.chat_id}. ` +
            `Refusing to create a new key — this would corrupt existing messages. ` +
            `The chat will be stored without a key; it will be decryptable once the ` +
            `correct key is loaded via receiveKeyFromServer().`,
        );
      }
      // Store the chat without a key — it will be populated later when
      // the correct key arrives via Phase 1a receiveKeyFromServer() or
      // a subsequent sync that includes encrypted_chat_key.
      return encryptedChat;
    }
    console.log(
      `[ChatDatabase] Generating NEW chat key for chat ${chat.chat_id} (new chat creation)`,
    );
    if (chat.team_id) {
      chatKey = chatKeyManager.createKeyForNewChat(chat.chat_id);
      encryptedChat.encrypted_chat_key = await wrapTeamChatKey(
        chat.team_id,
        chatKey,
      );
    } else {
      const result = await chatKeyManager.createAndPersistKeyLocked(chat.chat_id);
      chatKey = result.chatKey;
      encryptedChat.encrypted_chat_key = result.encryptedChatKey;
    }
  }

  // Ensure encrypted_chat_key is present in the stored object
  if (
    !encryptedChat.encrypted_chat_key &&
    !chat.is_anonymous &&
    !isSharedChatKeySource(chat.chat_id)
  ) {
    const encryptedChatKey = await wrapPersistedChatKey(chat.team_id, chatKey, chat.chat_visibility);
    if (encryptedChatKey) {
      encryptedChat.encrypted_chat_key = encryptedChatKey;
    } else {
      console.error(
        `[ChatDatabase] ❌ Failed to encrypt chat key for chat ${chat.chat_id} — master key may be missing`,
      );
    }
  }

  if (chat.is_anonymous) {
    encryptedChat.encrypted_chat_key = null;
  }

  // Stamp key_version and key_fingerprint for decryption-failure diagnosis and future key rotation.
  // key_version starts at 1 for new chats; existing chats without this field read as null (version unknown).
  if (!encryptedChat.key_version) {
    encryptedChat.key_version = 1;
  }
  encryptedChat.key_fingerprint = computeKeyFingerprint(chatKey);

  // TODO: Add encryption for new fields when implemented:
  // - encrypted_chat_summary (from post-processing)
  // - encrypted_chat_tags (from post-processing)
  // - encrypted_follow_up_request_suggestions (from post-processing)

  // Note: encrypted_draft_md is already encrypted by the draft service, so we don't encrypt it again

  return encryptedChat;
}

/**
 * Decrypt chat data after loading from IndexedDB
 * EXCEPTION: Public chats (chat_id starting with 'demo-' or 'legal-') are NOT decrypted
 * since they're stored as plaintext (public template content)
 */
export async function decryptChatFromStorage(
  dbInstance: ChatDatabaseInstance,
  chat: Chat,
): Promise<Chat> {
  // Skip decryption entirely for public chats (demo + legal) - they're stored as plaintext
  if (chat.chat_id.startsWith("demo-") || chat.chat_id.startsWith("legal-")) {
    console.debug(
      `[ChatDatabase] Skipping decryption for public chat: ${chat.chat_id}`,
    );
    return { ...chat }; // Return as-is without decryption
  }

  const decryptedChat = { ...chat };

  // Ensure required fields have default values if they're undefined
  // This handles cases where older database records might not have these fields
  // Note: Version fields should never be undefined since addChat() ensures defaults
  // But keep fallbacks for safety (e.g., old data from before the fix, or direct DB manipulation)
  if (decryptedChat.messages_v === undefined) {
    decryptedChat.messages_v = 0;
  }
  if (decryptedChat.title_v === undefined) {
    decryptedChat.title_v = 0;
  }
  if (decryptedChat.draft_v === undefined) {
    decryptedChat.draft_v = 0;
  }

  // Title decryption is handled by the UI layer when needed
  // The database layer just stores encrypted titles
  // No need to decrypt here as the UI will handle decryption on demand

  // Handle decryption of new encrypted fields with chat-specific key
  if (chat.is_anonymous && chat.anonymous_encrypted_chat_key) {
    const anonymousKey = await unwrapAnonymousChatKey(chat.anonymous_encrypted_chat_key);
    if (anonymousKey) {
      chatKeyManager.injectKey(chat.chat_id, anonymousKey, "anonymous_session");
    } else {
      chatKeyManager.removeKey(chat.chat_id);
    }
  }

  // Handle decryption of new encrypted fields with chat-specific key
  if (chat.encrypted_chat_key) {
    // CRITICAL: Always clear is_hidden flags first to ensure fresh state
    // This prevents chats encrypted with a different code from showing up when unlocked with a new code
    decryptedChat.is_hidden = false;
    decryptedChat.is_hidden_candidate = false;

    if (chat.team_id) {
      try {
        const { unwrapTeamOrDirectChatKey } = await import("../directChatService");
        const teamChatKey = await unwrapTeamOrDirectChatKey(
          chat.team_id,
          chat.chat_id,
          chat.encrypted_chat_key,
          chat.chat_visibility,
        );
        chatKeyManager.injectKey(
          chat.chat_id,
          teamChatKey,
          "server_sync",
        );
      } catch (error) {
        // A temporarily unavailable Team key must not erase a valid key that was
        // already created or loaded in this tab. The write guard will fail closed.
        console.error(
          `[ChatDatabase] Failed to unwrap Team chat key while reading chat ${chat.chat_id}`,
          error,
        );
      }
    } else {
      // Always check the decryption path to determine if chat is hidden, even if we have a cached key
      // This ensures hidden chats are properly identified and filtered
      const { hiddenChatService } = await import("../hiddenChatService");
      const result = await hiddenChatService.tryDecryptChatKey(
        chat.encrypted_chat_key,
      );

      // If normal decryption fails, mark as a hidden candidate for UI filtering.
      // This keeps locked hidden chats out of the main list without a DB flag.
      if (result.isHiddenCandidate) {
        decryptedChat.is_hidden_candidate = true;
      }

      if (result.chatKey) {
        // Inject into ChatKeyManager (single source of truth)
        chatKeyManager.injectKey(chat.chat_id, result.chatKey, "master_key");
        if (result.isHidden) {
          decryptedChat.is_hidden = true;
        } else {
          decryptedChat.is_hidden = false;
        }
      } else {
        // Both decryption paths failed - could be corrupted or a locked hidden chat
        console.debug(
          `[ChatDatabase] Failed to decrypt chat key for chat ${chat.chat_id} (both normal and hidden paths failed)`,
        );
        // Clear any stale key since decryption failed
        chatKeyManager.removeKey(chat.chat_id);
        // is_hidden is already false from the initial clear above
      }
    }

    // Note: We don't decrypt icon and category here because they should be decrypted
    // on-demand by the UI layer when needed, not stored as part of the Chat object.
    // The Chat object should only contain the encrypted fields for zero-knowledge architecture.

    // TODO: Add decryption for other new fields when implemented:
    // - encrypted_chat_summary -> decrypted chat_summary
    // - encrypted_chat_tags -> decrypted chat_tags
    // - encrypted_follow_up_request_suggestions -> decrypted follow_up_request_suggestions
  }

  // Note: encrypted_draft_md and encrypted_draft_preview are already encrypted by the draft service
  // and should be decrypted by the draft service or cache. The database just stores them as-is.
  // Make sure these fields are preserved in the returned chat object.

  return decryptedChat;
}

// ============================================================================
// CHAT CRUD OPERATIONS
// ============================================================================

const CHAT_TRANSACTION_TIMEOUT_MS = 10_000;

/**
 * Add or update a chat in the database
 */
export async function addChat(
  dbInstance: ChatDatabaseInstance,
  chat: Chat,
  transaction?: IDBTransaction,
  options?: { isFromSync?: boolean; forceIncomingEncryptedChatKey?: boolean; writeGuard?: () => void },
): Promise<void> {
  console.debug(
    `[ChatDatabase] addChat called for chat ${chat.chat_id} with transaction: ${!!transaction}`,
  );

  // CRITICAL: During forced logout (missing master key), only allow adding public or anonymous chats.
  // Refuse to save encrypted user chats since they cannot be decrypted later without the master key.
  if (
    get(forcedLogoutInProgress) &&
    !isPublicChat(chat.chat_id ?? "") &&
    !isAnonymousChatId(chat.chat_id)
  ) {
    console.error(
      `[ChatDatabase] Refusing to addChat during forced logout - chat ${chat.chat_id}`,
    );
    throw new Error("Cannot create encrypted chat during forced logout");
  }

  const epoch = getWorkspaceCacheEpoch();
  const assertCurrentWrite = () => {
    if (epoch !== getWorkspaceCacheEpoch()) throw new Error("Chat write scope changed");
    options?.writeGuard?.();
  };
  if (!dbInstance.db || get(isLoggingOut)) {
    await dbInstance.init();
    assertCurrentWrite();
  }

  // Queue the read on the supplied transaction while it is still active.
  // A replacement readonly transaction is used only if that handle has ended.
  let persistedChat: Chat | null | undefined;
  if (transaction && chat.chat_id && !isPublicChat(chat.chat_id)) {
    try {
      persistedChat = await dbInstance.getRawChat(chat.chat_id, transaction);
    } catch (error) {
      if (!(error instanceof DOMException) ||
        (error.name !== "InvalidStateError" && error.name !== "TransactionInactiveError")) throw error;
      assertCurrentWrite();
      persistedChat = await dbInstance.getRawChat(chat.chat_id);
    }
    assertCurrentWrite();
  }

  // CRITICAL FIX: Ensure draft_v always defaults to 0 if undefined
  // This prevents warnings during decryption and ensures consistency
  // CRITICAL FIX: Ensure last_edited_overall_timestamp exists for getAllChats index query
  // If missing, fall back to updated_at (which always exists from server)
  // Fall back through updated_at → created_at before using Date.now(); a new
  // chat is stamped with the current time only when it has no timestamps at all.
  const chatWithDefaults: Chat = {
    ...chat,
    ...(await (await chatRowDecisions()).chatDefaults(chat, Math.floor(Date.now() / 1000))),
  };

  // CRITICAL FIX: For external transactions, we need to do async work BEFORE checking transaction state
  // because IndexedDB transactions auto-commit when there are no pending operations
  // If we do async work after receiving the transaction, it might finish before we use it
  const usesExternalTransaction = !!transaction;
  assertCurrentWrite();

  // CRITICAL FIX: Do async encryption work BEFORE using the transaction
  // This ensures the transaction is still active when we try to use it
  let pendingRotation: Uint8Array | undefined;
  const chatToSave = await encryptChatForStorage(
    dbInstance,
    chatWithDefaults,
    transaction ? { ...options, prepareForcedRotation: key => { pendingRotation = key; } } : options,
    persistedChat,
  );
  assertCurrentWrite();
  delete chatToSave.messages;

  return new Promise<void>((resolve, reject) => {
    let activeTransaction: IDBTransaction | null = transaction ?? null;
    let ownsActiveTransaction = false;
    let settled = false;

    function resolveOnce() {
      if (settled) return;
      settled = true;
      clearTimeout(transactionTimeout);
      resolve();
    }
    function rejectOnce(error: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(transactionTimeout);
      reject(error);
    }
    const publishRotationOnCommit = (writingTransaction: IDBTransaction) => {
      const key = pendingRotation;
      if (!key) return;
      writingTransaction.addEventListener("complete", () => {
        try {
          assertCurrentWrite();
        } catch {
          return; // A committed ciphertext is never published into a superseding scope.
        }
        chatKeyManager.injectKey(chatToSave.chat_id, key, "server_sync", true);
      }, { once: true });
    };
    // When a caller's transaction expires, the replacement transaction must
    // compare the exact wrapper basis used by asynchronous key preparation.
    const queueReplacementWrite = (replacement: IDBTransaction) => {
      const store = replacement.objectStore(dbInstance.CHATS_STORE_NAME);
      const put = () => {
        assertCurrentWrite();
        if (isDeletedChat(chatToSave.chat_id)) return resolveOnce();
        const request = store.put(chatToSave);
        publishRotationOnCommit(replacement);
        request.onerror = () => rejectOnce(request.error);
      };
      assertCurrentWrite();
      if (persistedChat === undefined) {
        put();
        return;
      }
      const latest = store.get(chatToSave.chat_id);
      latest.onerror = () => rejectOnce(latest.error);
      latest.onsuccess = () => {
        if (settled) return;
        try {
          assertCurrentWrite();
          const current = (latest.result ?? null) as Chat | null;
          if (Boolean(current) !== Boolean(persistedChat) ||
            current?.encrypted_chat_key !== persistedChat?.encrypted_chat_key ||
            current?.anonymous_encrypted_chat_key !== persistedChat?.anonymous_encrypted_chat_key ||
            (current?.team_id ?? null) !== (persistedChat?.team_id ?? null) ||
            (current?.chat_visibility ?? null) !== (persistedChat?.chat_visibility ?? null)) {
            throw new Error("Persisted chat key changed while preparing the write");
          }
          put();
        } catch (error) {
          rejectOnce(error);
        }
      };
    };

    const transactionTimeout = setTimeout(() => {
      const timeoutError = new Error(
        `IndexedDB transaction timed out while saving chat ${chatToSave.chat_id}`,
      );
      rejectOnce(timeoutError);
      if (activeTransaction && ownsActiveTransaction) {
        try {
          activeTransaction.abort();
        } catch {
          // The transaction may have completed just before the timeout fired.
        }
      }
    }, CHAT_TRANSACTION_TIMEOUT_MS);

    (async () => {
      // CRITICAL FIX: Check if external transaction is still active before using it
      if (usesExternalTransaction && transaction) {
        // Check transaction state - if it's finished, we need to create a new one
        try {
          // Try to access the transaction's mode - if it throws, the transaction is finished
          const mode = transaction.mode;
          if (!mode) throw new Error("Transaction mode is undefined");

          // Also check if transaction is still active by checking error property
          if (transaction.error !== null) {
            throw new Error(`Transaction has error: ${transaction.error}`);
          }
        } catch (e) {
          console.warn(
            `[ChatDatabase] External transaction is no longer active for chat ${chatToSave.chat_id}, creating new transaction:`,
            e,
          );
          // Transaction is finished, create a new one
          const newTransaction = await dbInstance.getTransaction(
            dbInstance.CHATS_STORE_NAME,
            "readwrite",
          );
          if (settled) return;
          activeTransaction = newTransaction;
          ownsActiveTransaction = true;

          // CRITICAL FIX: Set up transaction handlers BEFORE queuing any operations
          newTransaction.oncomplete = () => {
            console.debug(
              "[ChatDatabase] ✅ New transaction for addChat completed successfully for chat:",
              chatToSave.chat_id,
            );
            resolveOnce();
          };

          newTransaction.onerror = () => {
            console.error(
              "[ChatDatabase] ❌ New transaction for addChat failed for chat:",
              chatToSave.chat_id,
              "Error:",
              newTransaction.error,
            );
            rejectOnce(newTransaction.error);
          };

          newTransaction.onabort = () => {
            console.error(
              "[ChatDatabase] ❌ New transaction for addChat aborted for chat:",
              chatToSave.chat_id,
            );
            rejectOnce(new Error("Transaction aborted"));
          };

          queueReplacementWrite(newTransaction);

          return;
        }
      }

      const currentTransaction =
        transaction ||
        (await dbInstance.getTransaction(
          dbInstance.CHATS_STORE_NAME,
          "readwrite",
        ));
      if (settled) return;
      activeTransaction = currentTransaction;
      ownsActiveTransaction = !usesExternalTransaction;

      console.debug(
        `[ChatDatabase] Using ${usesExternalTransaction ? "external" : "internal"} transaction for chat ${chatToSave.chat_id}`,
      );

      // CRITICAL FIX: Check transaction state one more time right before using it
      try {
        // CRITICAL FIX: Set up transaction handlers BEFORE queuing any operations
        // This prevents a race condition where the transaction auto-commits before we set handlers
        if (!usesExternalTransaction) {
          currentTransaction.oncomplete = () => {
            console.debug(
              "[ChatDatabase] ✅ Transaction for addChat completed successfully for chat:",
              chatToSave.chat_id,
            );
            resolveOnce();
          };
          currentTransaction.onerror = () => {
            const error = currentTransaction.error;
            const errorName =
              error instanceof DOMException ? error.name : "Unknown";
            const errorMessage = error?.message || "Unknown error";
            console.error(
              `[ChatDatabase] ❌ Transaction for addChat failed for chat: ${chatToSave.chat_id}, Error: ${errorName} - ${errorMessage}`,
              error,
            );
            rejectOnce(error || new Error("Transaction error"));
          };
          currentTransaction.onabort = () => {
            const error = currentTransaction.error;
            const errorName =
              error instanceof DOMException ? error.name : "Unknown";
            const errorMessage = error?.message || "Unknown reason";
            console.error(
              `[ChatDatabase] ❌ Transaction for addChat aborted for chat: ${chatToSave.chat_id}, Error: ${errorName} - ${errorMessage}`,
              error,
            );

            // Check for QuotaExceededError - this is critical and should be logged prominently
            if (
              error instanceof DOMException &&
              error.name === "QuotaExceededError"
            ) {
              console.error(
                `[ChatDatabase] ❌❌❌ CRITICAL: QuotaExceededError when saving chat ${chatToSave.chat_id}! IndexedDB storage quota exceeded!`,
              );
            }

            rejectOnce(
              error || new Error(`Transaction aborted: ${errorMessage}`),
            );
          };
        }

        const store = currentTransaction.objectStore(
          dbInstance.CHATS_STORE_NAME,
        );
        assertCurrentWrite();
        if (isDeletedChat(chatToSave.chat_id)) return resolveOnce();
        const request = store.put(chatToSave);
        publishRotationOnCommit(currentTransaction);

        console.debug(
          `[ChatDatabase] IndexedDB put request initiated for chat ${chatToSave.chat_id}`,
        );

        request.onsuccess = () => {
          console.debug(
            "[ChatDatabase] Chat put request successful (queued):",
            chatToSave.chat_id,
            "Versions:",
            {
              m: chatToSave.messages_v,
              t: chatToSave.title_v,
              d: chatToSave.draft_v,
            },
          );
          if (usesExternalTransaction) {
            console.debug(
              `[ChatDatabase] External transaction - operation queued for chat ${chatToSave.chat_id}`,
            );
            // CRITICAL FIX: Don't resolve yet! The transaction might not be committed.
            // The calling code should wait for transaction.oncomplete
            resolveOnce(); // Resolve to indicate the operation was queued successfully
          }
          // For internal transactions, resolve() is called in oncomplete handler above
        };
        request.onerror = () => {
          const error = request.error;
          const errorName =
            error instanceof DOMException ? error.name : "Unknown";
          const errorMessage = error?.message || "Unknown error";
          console.error(
            `[ChatDatabase] ❌ Error in chat store.put operation for ${chatToSave.chat_id}: ${errorName} - ${errorMessage}`,
            error,
          );

          // Check for QuotaExceededError - this is critical
          if (
            error instanceof DOMException &&
            error.name === "QuotaExceededError"
          ) {
            console.error(
              `[ChatDatabase] ❌❌❌ CRITICAL: QuotaExceededError when saving chat ${chatToSave.chat_id}! IndexedDB storage quota exceeded!`,
            );
          }

          rejectOnce(error); // This will also cause the transaction to abort if not handled
        };
      } catch (error) {
        // Transaction is no longer active (InvalidStateError or similar)
        const err = error as { name?: string; message?: string };
        if (
          err?.name === "InvalidStateError" ||
          err?.message?.includes("transaction")
        ) {
          console.debug(
            `[ChatDatabase] Transaction expired for chat ${chatToSave.chat_id}, retrying with new transaction`,
          );
          // Create a new transaction and retry
          try {
            const newTransaction = await dbInstance.getTransaction(
              dbInstance.CHATS_STORE_NAME,
              "readwrite",
            );
            if (settled) return;
            activeTransaction = newTransaction;
            ownsActiveTransaction = true;

            // CRITICAL FIX: Set up transaction handlers BEFORE queuing any operations
            newTransaction.oncomplete = () => {
              console.debug(
                "[ChatDatabase] ✅ New transaction for addChat completed successfully for chat:",
                chatToSave.chat_id,
              );
              resolveOnce();
            };

            newTransaction.onerror = () => {
              console.error(
                "[ChatDatabase] ❌ New transaction for addChat failed for chat:",
                chatToSave.chat_id,
                "Error:",
                newTransaction.error,
              );
              rejectOnce(newTransaction.error);
            };

            newTransaction.onabort = () => {
              console.error(
                "[ChatDatabase] ❌ New transaction for addChat aborted for chat:",
                chatToSave.chat_id,
              );
              rejectOnce(new Error("Transaction aborted"));
            };

            queueReplacementWrite(newTransaction);
          } catch (retryError) {
            console.error(
              `[ChatDatabase] Failed to create new transaction for chat ${chatToSave.chat_id}:`,
              retryError,
            );
            rejectOnce(retryError);
          }
        } else {
          // Some other error - rethrow it
          console.error(
            `[ChatDatabase] Unexpected error in addChat for chat ${chatToSave.chat_id}:`,
            error,
          );
          rejectOnce(error);
        }
      }
    })().catch(rejectOnce);
  });
}

export interface ChatListReadOptions {
  limit?: number;
  offset?: number;
  teamId?: string | null;
  rootsOnly?: boolean;
  decrypt?: boolean;
}

/**
 * Get chats from the database, sorted by last_edited_overall_timestamp (newest first).
 */
export async function getAllChats(
  dbInstance: ChatDatabaseInstance,
  transaction?: IDBTransaction,
  options: ChatListReadOptions = {},
): Promise<Chat[]> {
  const { limit, offset = 0, teamId, rootsOnly, decrypt = true } = options;
  console.debug(
    `[ChatDatabase] getAllChats called with transaction: ${!!transaction}, limit: ${limit ?? "none"}`,
  );

  // During logout the keys are cleared. Reading here would cache decryption
  // failures and serve them as untitled chats after re-login.
  if (get(forcedLogoutInProgress) || get(isLoggingOut) || limit === 0) return [];

  await dbInstance.init();
  const currentTransaction = transaction ??
    await dbInstance.getTransaction(dbInstance.CHATS_STORE_NAME, "readonly");
  const index = currentTransaction.objectStore(dbInstance.CHATS_STORE_NAME)
    .index("last_edited_overall_timestamp");
  const rawChats = await new Promise<Chat[]>((resolve, reject) => {
    const rows: Chat[] = [];
    let remainingOffset = offset;
    const request = index.openCursor(null, "prev");
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;

      const chat = cursor.value as Chat;
      const matchesTeam = teamId === undefined || (chat.team_id ?? null) === teamId;
      const matchesRoot = !rootsOnly || (!chat.parent_id && !chat.is_sub_chat);
      if (matchesTeam && matchesRoot) {
        if (remainingOffset > 0) {
          remainingOffset--;
        } else {
          const row = { ...chat };
          delete row.messages;
          rows.push(row);
          if (limit !== undefined && rows.length >= limit) return;
        }
      }
      cursor.continue();
    };
    request.onerror = () => reject(request.error);
    currentTransaction.addEventListener("complete", () => resolve(rows), { once: true });
    currentTransaction.addEventListener("abort", () => reject(currentTransaction.error), { once: true });
  });

  if (!decrypt) return rawChats;
  const decryptedChats: Chat[] = [];
  for (const chat of rawChats) {
    try {
      decryptedChats.push(await decryptChatFromStorage(dbInstance, chat));
    } catch (error) {
      console.error(`[ChatDatabase] Error decrypting chat ${chat.chat_id}:`, error);
      decryptedChats.push(chat);
    }
  }
  return decryptedChats;
}

/**
 * Get sub-chats for one parent without decrypting every chat in the database.
 * This is intentionally separate from getAllChats() because message-level
 * preview rendering can call it during sync bursts.
 */
export async function getSubChatsForParent(
  dbInstance: ChatDatabaseInstance,
  parentChatId: string,
): Promise<Chat[]> {
  if (get(forcedLogoutInProgress) || get(isLoggingOut)) {
    console.debug(
      "[ChatDatabase] Skipping getSubChatsForParent during logout - returning empty array",
    );
    return [];
  }

  await dbInstance.init();
  return new Promise((resolve, reject) => {
    const execute = async () => {
      try {
        const transaction = await dbInstance.getTransaction(
          dbInstance.CHATS_STORE_NAME,
          "readonly",
        );
        const store = transaction.objectStore(dbInstance.CHATS_STORE_NAME);
        const request = store.openCursor();
        const rawSubChats: Chat[] = [];

        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) {
            const chatData = { ...cursor.value } as Chat;
            if (chatData.parent_id === parentChatId) {
              delete chatData.messages;
              rawSubChats.push(chatData);
            }
            cursor.continue();
            return;
          }

          transaction.oncomplete = async () => {
            const decryptedChats: Chat[] = [];
            for (const rawChat of rawSubChats) {
              try {
                decryptedChats.push(
                  await decryptChatFromStorage(dbInstance, rawChat),
                );
              } catch (error) {
                console.error(
                  `[ChatDatabase] Error decrypting sub-chat ${rawChat.chat_id}:`,
                  error,
                );
                decryptedChats.push(rawChat);
              }
            }
            resolve(decryptedChats);
          };
        };

        request.onerror = () => {
          console.error("[ChatDatabase] Error getting sub-chats:", request.error);
          reject(request.error);
        };

        transaction.onerror = () => {
          console.error(
            "[ChatDatabase] getSubChatsForParent transaction failed:",
            transaction.error,
          );
          reject(transaction.error);
        };
      } catch (e) {
        reject(e);
      }
    };
    execute();
  });
}

/**
 * Get a single chat by ID
 */
export async function getChat(
  dbInstance: ChatDatabaseInstance,
  chat_id: string,
  transaction?: IDBTransaction,
): Promise<Chat | null> {
  // CRITICAL: During forced logout (missing master key), only allow loading public or anonymous chats.
  // Encrypted user chats cannot be decrypted without the master key, so return null to prevent errors.
  if (
    get(forcedLogoutInProgress) &&
    !isPublicChat(chat_id) &&
    !isAnonymousChatId(chat_id)
  ) {
    console.debug(
      `[ChatDatabase] Skipping getChat for encrypted chat ${chat_id} during forced logout - returning null`,
    );
    return null;
  }

  if (!dbInstance.db || get(isLoggingOut)) {
    await dbInstance.init();
  }
  return new Promise((resolve, reject) => {
    const execute = async () => {
      try {
        const currentTransaction =
          transaction ||
          (await dbInstance.getTransaction(
            dbInstance.CHATS_STORE_NAME,
            "readonly",
          ));
        const store = currentTransaction.objectStore(
          dbInstance.CHATS_STORE_NAME,
        );
        const request = store.get(chat_id);

        request.onsuccess = async () => {
          const chatData = request.result;
          if (chatData) {
            delete chatData.messages; // Ensure messages property is not returned
            try {
              const decryptedChat = await decryptChatFromStorage(
                dbInstance,
                chatData,
              );
              resolve(decryptedChat);
            } catch (e) {
              reject(e);
            }
          } else {
            resolve(null);
          }
        };
        request.onerror = () => {
          console.error(
            `[ChatDatabase] Error getting chat ${chat_id}:`,
            request.error,
          );
          reject(request.error);
        };
      } catch (error) {
        console.error(
          `[ChatDatabase] Error in getChat for chat_id ${chat_id}:`,
          error,
        );
        reject(error);
      }
    };
    execute();
  });
}

/**
 * Get a single chat by ID without decrypting chat-key encrypted metadata.
 *
 * Use this only for encrypted-field update paths that must not depend on the
 * local chat key being available, such as synced draft broadcasts. Most callers
 * should use getChat() so they receive decrypted display metadata.
 */
export async function getRawChat(
  dbInstance: ChatDatabaseInstance,
  chat_id: string,
  transaction?: IDBTransaction,
): Promise<Chat | null> {
  if (
    get(forcedLogoutInProgress) &&
    !isPublicChat(chat_id) &&
    !isAnonymousChatId(chat_id)
  ) {
    console.debug(
      `[ChatDatabase] Skipping getRawChat for encrypted chat ${chat_id} during forced logout - returning null`,
    );
    return null;
  }

  if (!dbInstance.db) {
    await dbInstance.init();
  }
  return new Promise((resolve, reject) => {
    const execute = async () => {
      try {
        const currentTransaction =
          transaction ||
          dbInstance.db?.transaction(dbInstance.CHATS_STORE_NAME, "readonly");
        if (!currentTransaction) {
          throw new Error("Database not initialized for raw chat read");
        }
        const store = currentTransaction.objectStore(
          dbInstance.CHATS_STORE_NAME,
        );
        const request = store.get(chat_id);

        request.onsuccess = () => {
          const chatData = request.result;
          if (!chatData) {
            resolve(null);
            return;
          }
          const rawChat = { ...chatData } as Chat;
          delete rawChat.messages;
          resolve(rawChat);
        };
        request.onerror = () => {
          console.error(
            `[ChatDatabase] Error getting raw chat ${chat_id}:`,
            request.error,
          );
          reject(request.error);
        };
      } catch (error) {
        console.error(
          `[ChatDatabase] Error in getRawChat for chat_id ${chat_id}:`,
          error,
        );
        reject(error);
      }
    };
    execute();
  });
}

/** Atomically change a client-only Team draft intent without replacing a newer ACK/chat row. */
export async function setTeamDraftPendingSync(
  dbInstance: ChatDatabaseInstance,
  chatId: string,
  teamId: string,
  pending: "update" | "delete" | undefined,
  writeGuard: () => boolean,
  expected?: { kind: "update" | "delete"; cipher?: string | null; version?: number; clearedDraftVersion?: number },
): Promise<Chat | null> {
  if (get(forcedLogoutInProgress) || get(isLoggingOut) || !writeGuard()) return null;
  await dbInstance.init();
  if (!writeGuard()) return null;
  const decisions = await chatRowDecisions();
  // Rust decides on a snapshot; the write re-checks that the row is unchanged.
  return rewriteChatRow(dbInstance, chatId, async (chat) => {
    if (!writeGuard()) return { kind: "skip", value: null };
    const decision = await decisions.teamDraftIntent({ chat: chat ?? null, teamId, pending, expected });
    return decision.apply
      ? { kind: "write", next: applyRowPatch({ ...chat! }, decision) }
      : { kind: "skip", value: null };
  }, writeGuard);
}

/** Draft ciphertext is master-key encrypted; never replace its chat security/header snapshot. */
export type ChatDraftFields = Partial<Pick<Chat,
  "encrypted_draft_md" | "encrypted_draft_preview" | "draft_v" | "cleared_draft_v" |
  "ideabucket" | "ideabucket_processing_window_id" | "updated_at"
>>;

/**
 * Update only draft fields under the same transaction that reads the latest row.
 * A sync broadcast may explicitly seed an absent draft shell. Local edits never
 * recreate a deleted chat. No key recovery, generation or replacement runs here.
 */
export async function saveChatDraftFields(
  dbInstance: ChatDatabaseInstance,
  chatId: string,
  fields: ChatDraftFields,
  missingRow?: Chat,
): Promise<Chat | null> {
  if (get(forcedLogoutInProgress) || get(isLoggingOut)) {
    throw new Error("Cannot write chat draft during logout");
  }
  if (!dbInstance.db) await dbInstance.init();
  const decisions = await chatRowDecisions();
  // Rust decides on a snapshot; the write re-checks that the row is unchanged.
  return rewriteChatRow(dbInstance, chatId, async (current) => {
    const decision = await decisions.draftMerge({ chatId, current: current ?? null, fields, missingRow: missingRow ?? null });
    if (decision.action === "none") return { kind: "skip", value: null };
    if (decision.action === "abort") return { kind: "abort", message: "Draft transaction aborted" };
    if (decision.action === "keep") return { kind: "skip", value: current! };
    const saved = applyRowPatch({ ...(current ?? missingRow!) }, decision);
    delete saved.messages;
    return { kind: "write", next: saved };
  });
}

/**
 * Write already-encrypted chat metadata without chat-key recovery or generation.
 *
 * This is intentionally narrow: use it for sync payloads whose encrypted fields
 * are already server-authoritative and do not require local chat-key access.
 */
export async function upsertRawChat(
  dbInstance: ChatDatabaseInstance,
  chat: Chat,
  transaction?: IDBTransaction,
): Promise<void> {
  if (
    get(forcedLogoutInProgress) &&
    !isPublicChat(chat.chat_id ?? "") &&
    !isAnonymousChatId(chat.chat_id)
  ) {
    console.error(
      `[ChatDatabase] Refusing to upsertRawChat during forced logout - chat ${chat.chat_id}`,
    );
    throw new Error("Cannot write encrypted chat during forced logout");
  }

  if (!dbInstance.db) {
    await dbInstance.init();
  }
  const chatToSave: Chat = {
    ...chat,
    ...(await (await chatRowDecisions()).chatDefaults(chat, Math.floor(Date.now() / 1000))),
  };
  delete chatToSave.messages;

  return new Promise<void>((resolve, reject) => {
    const execute = async () => {
      try {
        const currentTransaction =
          transaction ||
          dbInstance.db?.transaction(dbInstance.CHATS_STORE_NAME, "readwrite");
        if (!currentTransaction) {
          throw new Error("Database not initialized for raw chat write");
        }
        const store = currentTransaction.objectStore(
          dbInstance.CHATS_STORE_NAME,
        );
        if (isDeletedChat(chatToSave.chat_id)) return resolve();
        const request = store.put(chatToSave);

        request.onsuccess = () => {
          if (transaction) resolve();
        };
        request.onerror = () => {
          console.error(
            `[ChatDatabase] Error in raw chat store.put operation for ${chatToSave.chat_id}:`,
            request.error,
          );
          reject(request.error);
        };

        if (!transaction) {
          currentTransaction.oncomplete = () => resolve();
          currentTransaction.onerror = () => reject(currentTransaction.error);
          currentTransaction.onabort = () =>
            reject(currentTransaction.error ?? new Error("Transaction aborted"));
        }
      } catch (error) {
        console.error(
          `[ChatDatabase] Error in upsertRawChat for chat_id ${chatToSave.chat_id}:`,
          error,
        );
        reject(error);
      }
    };
    execute();
  });
}

/**
 * Delete a chat and all its messages
 * Also cleans up associated embeds (if not shared with other chats)
 */
export async function deleteChat(
  dbInstance: ChatDatabaseInstance,
  chat_id: string,
  transaction?: IDBTransaction,
): Promise<{ deletedEmbedIds: string[] }> {
  // The active chat component may be unmounted in another workspace. Fence any
  // in-flight message-window read before the first asynchronous deletion step.
  invalidateRecentChatWindow(chat_id, 'delete');
  await dbInstance.init();
  console.debug(`[ChatDatabase] Deleting chat ${chat_id} and its messages.`);

  // CRITICAL: Clean up embeds associated with this chat
  let deletedEmbedIds: string[] = [];

  // Only perform embed cleanup if NO transaction is provided.
  // If a transaction is provided, we cannot safely await without risking transaction timeout (TransactionInactiveError).
  // The caller of batch operations is responsible for pre-cleaning embeds if needed.
  if (!transaction) {
    // This must happen BEFORE the transaction starts to avoid transaction timeout
    // which happens if we await between transaction creation and first request.
    // Import embedStore dynamically to avoid circular dependencies
    try {
      const { embedStore } = await import("../embedStore");
      deletedEmbedIds = await embedStore.deleteEmbedsForChat(chat_id);
      console.debug(
        `[ChatDatabase] Cleaned up ${deletedEmbedIds.length} embeds for chat ${chat_id}`,
      );
    } catch (embedError) {
      // Log but don't fail the entire deletion - embeds can be orphaned but chat must be deleted
      console.error(
        `[ChatDatabase] Error cleaning up embeds for chat ${chat_id}:`,
        embedError,
      );
    }
  }

  const currentTransaction =
    transaction ||
    (await dbInstance.getTransaction(
      [dbInstance.CHATS_STORE_NAME, MESSAGES_STORE_NAME],
      "readwrite",
    ));
  currentTransaction.addEventListener("complete", () => invalidateRecentChatWindow(chat_id, 'delete'));
  invalidateOpenedHistory(currentTransaction, chat_id);

  const chatStore = currentTransaction.objectStore(dbInstance.CHATS_STORE_NAME);
  const messagesStore = currentTransaction.objectStore(MESSAGES_STORE_NAME);
  const messagesChatIdIndex = messagesStore.index("chat_id");

  return new Promise((resolve, reject) => {
    // Step 1: Delete the chat entry
    const deleteChatRequest = chatStore.delete(chat_id);

    deleteChatRequest.onsuccess = () => {
      console.debug(
        `[ChatDatabase] Chat entry ${chat_id} deleted from chats store.`,
      );

      // Step 2: Delete all messages for this chat
      const deleteMessagesPromises: Promise<void>[] = [];
      const messagesCursorRequest = messagesChatIdIndex.openCursor(
        IDBKeyRange.only(chat_id),
      );

      messagesCursorRequest.onsuccess = (event) => {
        const cursor = (event.target as IDBRequest<IDBCursorWithValue>).result;
        if (cursor) {
          // Delete this message
          deleteMessagesPromises.push(
            new Promise((res, rej) => {
              const deleteReq = cursor.delete();
              deleteReq.onsuccess = () => res();
              deleteReq.onerror = () => rej(deleteReq.error);
            }),
          );
          cursor.continue();
        } else {
          // Cursor is done - wait for all delete operations to complete
          console.debug(
            `[ChatDatabase] Found ${deleteMessagesPromises.length} messages to delete for chat ${chat_id}`,
          );
          Promise.all(deleteMessagesPromises)
            .then(() => {
              console.debug(
                `[ChatDatabase] All messages deleted for chat ${chat_id}`,
              );
            })
            .catch((error) => {
              console.error(
                `[ChatDatabase] Error deleting messages for chat ${chat_id}:`,
                error,
              );
              reject(error);
            });
        }
      };

      messagesCursorRequest.onerror = () => {
        console.error(
          `[ChatDatabase] Error opening cursor for messages of chat ${chat_id}:`,
          messagesCursorRequest.error,
        );
        reject(messagesCursorRequest.error);
      };
    };

    deleteChatRequest.onerror = () => {
      console.error(
        `[ChatDatabase] Error deleting chat entry ${chat_id}:`,
        deleteChatRequest.error,
      );
      reject(deleteChatRequest.error);
    };

    // Transaction completion handlers
    if (!transaction) {
      currentTransaction.oncomplete = () => {
        console.debug(
          `[ChatDatabase] Chat ${chat_id} and its messages deleted successfully.`,
        );
        resolve({ deletedEmbedIds });
      };
      currentTransaction.onerror = () => {
        console.error(
          `[ChatDatabase] Error in deleteChat transaction for ${chat_id}:`,
          currentTransaction.error,
        );
        reject(currentTransaction.error);
      };
      currentTransaction.onabort = () => {
        console.error(
          `[ChatDatabase] Transaction aborted for deleteChat ${chat_id}`,
        );
        reject(new Error("Transaction aborted"));
      };
    } else {
      // If part of a larger transaction, let caller handle oncomplete/onerror
      resolve({ deletedEmbedIds });
    }
  });
}

// ============================================================================
// DRAFT OPERATIONS
// ============================================================================

/**
 * Save a draft for the current user's chat
 */
export async function saveCurrentUserChatDraft(
  dbInstance: ChatDatabaseInstance,
  chat_id: string,
  draft_content: string | null,
  draft_preview: string | null = null,
): Promise<Chat | null> {
  await dbInstance.init();
  console.debug(
    "[ChatDatabase] Saving current user's encrypted draft for chat:",
    chat_id,
  );

  try {
    // Get the chat first to check if it exists
    const chat = await getChat(dbInstance, chat_id);
    if (!chat) {
      console.warn(
        `[ChatDatabase] Chat ${chat_id} not found when trying to save draft.`,
      );
      return null;
    }

    const nowTimestamp = Math.floor(Date.now() / 1000);
    const contentChanged = chat.encrypted_draft_md !== draft_content;

    if (contentChanged) {
      chat.draft_v = (chat.draft_v || 0) + 1;
    }
    chat.encrypted_draft_md = draft_content; // Now stores encrypted markdown string
    chat.encrypted_draft_preview = draft_preview; // Store encrypted preview for chat list display
    // CRITICAL: Don't update last_edited_overall_timestamp for drafts
    // Only messages should update this timestamp for proper sorting
    // Chats with drafts will appear at the top via sorting logic, but won't affect message-based sorting
    chat.updated_at = nowTimestamp; // Keep updated_at for internal tracking

    console.debug("[ChatDatabase] Saving draft with preview:", {
      chatId: chat_id,
      hasDraftContent: !!draft_content,
      hasPreview: !!draft_preview,
      previewLength: draft_preview?.length || 0,
      draftVersion: chat.draft_v,
    });

    // Use addChat without external transaction to ensure proper completion
    await addChat(dbInstance, chat);
    console.debug(
      `[ChatDatabase] Successfully saved draft for chat ${chat_id}`,
    );
    return chat;
  } catch (error) {
    console.error(
      `[ChatDatabase] Error in saveCurrentUserChatDraft for chat ${chat_id}:`,
      error,
    );
    throw error;
  }
}

/**
 * Create a new chat with a draft
 * NOTE: This function generates a NEW random UUID for the chat.
 * If you need to create a chat with a specific ID, use addChat() directly instead.
 */
export async function createNewChatWithCurrentUserDraft(
  dbInstance: ChatDatabaseInstance,
  draft_content: string,
  draft_preview: string | null = null,
  team_id: string | null = null,
): Promise<Chat> {
  // Log stack trace to help debug duplicate chat creation issues
  console.debug(
    `[ChatDatabase] createNewChatWithCurrentUserDraft called with draft_content length: ${draft_content?.length}, draft_preview length: ${draft_preview?.length}`,
  );
  console.debug(
    "[ChatDatabase] createNewChatWithCurrentUserDraft caller stack:",
    new Error().stack?.split("\n").slice(1, 5).join("\n"),
  );

  await dbInstance.init();
  const nowTimestamp = Math.floor(Date.now() / 1000);
  const newChatId = crypto.randomUUID();
  console.info(
    `[ChatDatabase] Creating NEW chat ${newChatId} with current user's draft (generates random UUID)`,
  );

  // Get current user ID to ensure ownership is recorded
  const { userDB } = await import("../userDB");
  const profile = await userDB.getUserProfile();
  const currentUserId = profile?.user_id;

  const chatToCreate: Chat = {
    chat_id: newChatId,
    team_id,
    team_chat_pending_commit: !!team_id,
    user_id: currentUserId || undefined,
    encrypted_title: null,
    messages_v: 0,
    title_v: 0,
    draft_v: 1, // Initial draft version
    encrypted_draft_md: draft_content,
    encrypted_draft_preview: draft_preview,
    last_edited_overall_timestamp: nowTimestamp,
    unread_count: 0,
    created_at: nowTimestamp,
    updated_at: nowTimestamp,
  };

  console.debug("[ChatDatabase] Creating new chat with draft preview:", {
    chatId: newChatId,
    hasDraftContent: !!draft_content,
    hasPreview: !!draft_preview,
    previewLength: draft_preview?.length || 0,
    hasEncryptedTitle: !!chatToCreate.encrypted_title,
    draftContentLength: draft_content?.length || 0,
    draftPreviewLength: draft_preview?.length || 0,
  });

  try {
    console.debug(
      `[ChatDatabase] About to call addChat for new chat ${newChatId}`,
    );
    // Use addChat without external transaction to ensure proper completion
    await addChat(dbInstance, chatToCreate);
    console.debug(
      `[ChatDatabase] Successfully created new chat ${newChatId} with draft`,
    );

    // Verify the chat was actually saved by trying to retrieve it
    console.debug(
      `[ChatDatabase] Verifying chat ${newChatId} was saved by retrieving it...`,
    );
    const verificationChat = await getChat(dbInstance, newChatId);
    console.debug(`[ChatDatabase] Verification result:`, {
      chatId: newChatId,
      found: !!verificationChat,
      hasEncryptedDraftMd: !!verificationChat?.encrypted_draft_md,
      hasEncryptedDraftPreview: !!verificationChat?.encrypted_draft_preview,
      draftVersion: verificationChat?.draft_v,
    });

    return chatToCreate;
  } catch (error) {
    console.error(
      `[ChatDatabase] Error in createNewChatWithCurrentUserDraft for chat ${newChatId}:`,
      error,
    );
    throw error;
  }
}

/**
 * Clear a draft from a chat
 * NOTE: This function does NOT update last_edited_overall_timestamp for the chat.
 * This is intentional to prevent old chats from jumping to the top of the list
 * when a draft is cleared (e.g. after message send or manual clear).
 */
export async function clearCurrentUserChatDraft(
  dbInstance: ChatDatabaseInstance,
  chat_id: string,
): Promise<Chat | null> {
  await dbInstance.init();
  try {
    const chat = await getChat(dbInstance, chat_id);
    if (chat) {
      console.debug(
        `[ChatDatabase] Clearing draft for chat ${chat_id}. Current draft_v: ${chat.draft_v}`,
      );

      // Preserve the consumed version locally so an in-flight sync snapshot
      // cannot restore the draft after this deletion.
      chat.cleared_draft_v = Math.max(
        chat.cleared_draft_v ?? 0,
        chat.draft_v ?? 0,
      );
      chat.encrypted_draft_md = null;
      chat.encrypted_draft_preview = null; // Clear preview as well
      chat.draft_v = 0; // Reset draft version to 0

      // CRITICAL: Don't update last_edited_overall_timestamp when clearing drafts.
      // Only messages should update this timestamp for proper sorting.
      // The chat should revert to its position based on last message timestamp.
      const nowTimestamp = Math.floor(Date.now() / 1000);
      chat.updated_at = nowTimestamp; // Keep updated_at for internal tracking

      // Use addChat without external transaction to ensure proper completion
      await addChat(dbInstance, chat);
      console.debug(
        `[ChatDatabase] Successfully cleared draft for chat ${chat_id}`,
      );
      return chat;
    }
    return null;
  } catch (error) {
    console.error(
      `[ChatDatabase] Error in clearCurrentUserChatDraft for chat ${chat_id}:`,
      error,
    );
    throw error;
  }
}

// ============================================================================
// BATCH/COMBINED OPERATIONS
// ============================================================================

/**
 * Add or update a chat with all its data (chat metadata + messages)
 */
export async function addOrUpdateChatWithFullData(
  dbInstance: ChatDatabaseInstance,
  chatData: Chat,
  messages: Message[] = [],
  transaction?: IDBTransaction,
  saveMessageFn?: (message: Message, tx?: IDBTransaction) => Promise<void>,
): Promise<void> {
  await dbInstance.init();
  console.debug(
    "[ChatDatabase] Adding/updating chat with full data:",
    chatData.chat_id,
  );
  const chatMetadata = { ...chatData };
  delete (chatMetadata as Partial<Chat> & { messages?: unknown }).messages; // Ensure messages are not part of chat metadata

  if (
    typeof chatMetadata.created_at === "string" ||
    (chatMetadata.created_at as unknown) instanceof Date
  ) {
    chatMetadata.created_at = Math.floor(
      new Date(chatMetadata.created_at as string | number | Date).getTime() /
        1000,
    );
  }
  if (
    typeof chatMetadata.updated_at === "string" ||
    (chatMetadata.updated_at as unknown) instanceof Date
  ) {
    chatMetadata.updated_at = Math.floor(
      new Date(chatMetadata.updated_at as string | number | Date).getTime() /
        1000,
    );
  }
  if (chatMetadata.encrypted_draft_md === undefined)
    chatMetadata.encrypted_draft_md = null;
  if (chatMetadata.encrypted_draft_preview === undefined)
    chatMetadata.encrypted_draft_preview = null;
  if (chatMetadata.draft_v === undefined) chatMetadata.draft_v = 0;

  const currentTransaction =
    transaction ||
    (await dbInstance.getTransaction(
      [dbInstance.CHATS_STORE_NAME, MESSAGES_STORE_NAME],
      "readwrite",
    ));

  const chatPromise = addChat(dbInstance, chatMetadata, currentTransaction);
  const messagePromises = saveMessageFn
    ? messages.map((msg) => saveMessageFn(msg, currentTransaction))
    : [];

  return new Promise<void>((resolve, reject) => {
    Promise.all([chatPromise, ...messagePromises])
      .then(() => {
        if (!transaction) {
          currentTransaction.oncomplete = () => resolve();
          currentTransaction.onerror = () => reject(currentTransaction.error);
        } else {
          resolve();
        }
      })
      .catch((error) => {
        if (!transaction && currentTransaction.abort)
          currentTransaction.abort();
        reject(error);
      });
  });
}

// ============================================================================
// METADATA-ONLY CHAT OPERATIONS (for expanded search coverage)
// ============================================================================

/**
 * Batch-save metadata-only chats to IndexedDB.
 *
 * These are chats from positions 101–1000 that have metadata (title, summary,
 * tags, icon, category) but no messages. They're stored in the same `chats`
 * object store as full chats, with `is_metadata_only: true` to distinguish them.
 *
 * Uses a single IndexedDB transaction for efficiency (~1-2ms per chat).
 * Skips chats that already exist in IndexedDB (avoids overwriting full chats
 * that may have been promoted from metadata-only).
 *
 * @param dbInstance - ChatDatabase instance
 * @param chats - Array of metadata-only Chat objects (with is_metadata_only: true)
 * @returns Number of chats actually saved (excludes already-existing ones)
 */
export async function batchSaveMetadataChats(
  dbInstance: ChatDatabaseInstance,
  chats: Chat[],
): Promise<number> {
  if (chats.length === 0) return 0;

  await dbInstance.init();

  // Pre-process all chats: encrypt and prepare for storage (async work done before transaction)
  const prepared: Chat[] = [];
  for (const chat of chats) {
    try {
      const isPublicChat =
        chat.chat_id?.startsWith("demo-") || chat.chat_id?.startsWith("legal-");
      const existingChat = chat.chat_id ? await dbInstance.getRawChat(chat.chat_id) : null;
      if (
        !chat.encrypted_chat_key &&
        !existingChat?.encrypted_chat_key &&
        !chat.is_anonymous &&
        !chat.anonymous_encrypted_chat_key &&
        !isPublicChat
      ) {
        console.warn(
          `[ChatDatabase] Skipping metadata-only synced chat ${chat.chat_id}: missing encrypted_chat_key`,
        );
        continue;
      }
      const chatToSave = await encryptChatForStorage(
        dbInstance,
        {
          ...chat,
          is_metadata_only: true,
          ...(await (await chatRowDecisions()).chatDefaults(chat, Math.floor(Date.now() / 1000))),
        },
        { isFromSync: true, forceIncomingEncryptedChatKey: false },
        existingChat,
      );
      delete chatToSave.messages;
      prepared.push(chatToSave);
    } catch (error) {
      console.error(
        `[ChatDatabase] Error preparing metadata chat ${chat.chat_id} for storage:`,
        error,
      );
    }
  }

  if (prepared.length === 0) return 0;

  return new Promise<number>((resolve, reject) => {
    (async () => {
      try {
        const transaction = await dbInstance.getTransaction(
          dbInstance.CHATS_STORE_NAME,
          "readwrite",
        );
        const store = transaction.objectStore(dbInstance.CHATS_STORE_NAME);
        let savedCount = 0;

        for (const chat of prepared) {
          // Use put (upsert) — if the chat already exists as a full chat, keep it.
          // Check first: only save if not already present OR if already metadata-only.
          const getRequest = store.get(chat.chat_id);
          getRequest.onsuccess = () => {
            const existing = getRequest.result;
            if (isDeletedChat(chat.chat_id)) return;
            if (existing && !existing.is_metadata_only) {
              // Already a full chat — don't overwrite with metadata-only
              return;
            }
            // Save metadata-only chat (new or updating existing metadata-only)
            store.put(chat);
            savedCount++;
          };
        }

        transaction.oncomplete = () => {
          console.debug(
            `[ChatDatabase] Batch saved ${savedCount}/${prepared.length} metadata-only chats`,
          );
          resolve(savedCount);
        };
        transaction.onerror = () => {
          console.error(
            "[ChatDatabase] Batch save metadata chats transaction failed:",
            transaction.error,
          );
          reject(transaction.error);
        };
      } catch (error) {
        reject(error);
      }
    })();
  });
}

/**
 * Get all metadata-only chat IDs currently in IndexedDB.
 * Used to send existing_chat_ids to the server during metadata sync
 * so unchanged chats can be skipped.
 *
 * @param dbInstance - ChatDatabase instance
 * @returns Array of chat IDs that are metadata-only
 */
export async function getMetadataOnlyChatIds(
  dbInstance: ChatDatabaseInstance,
): Promise<string[]> {
  await dbInstance.init();

  return new Promise<string[]>((resolve, reject) => {
    (async () => {
      try {
        const transaction = await dbInstance.getTransaction(
          dbInstance.CHATS_STORE_NAME,
          "readonly",
        );
        const store = transaction.objectStore(dbInstance.CHATS_STORE_NAME);
        const request = store.openCursor();
        const metadataOnlyIds: string[] = [];

        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) {
            if (cursor.value.is_metadata_only) {
              metadataOnlyIds.push(cursor.value.chat_id);
            }
            cursor.continue();
          }
        };

        transaction.oncomplete = () => {
          resolve(metadataOnlyIds);
        };
        transaction.onerror = () => {
          reject(transaction.error);
        };
      } catch (error) {
        reject(error);
      }
    })();
  });
}
