// frontend/packages/ui/src/services/chatSyncServiceHandlersAppSettings.ts
/**
 * WebSocket handlers for app memories requests.
 *
 * Implements permission-based data sharing with the AI assistant:
 * 1. Server's preprocessor determines which app settings/memories could be relevant
 * 2. Server sends "request_app_settings_memories" WebSocket message with requested keys
 * 3. Client shows Permission Dialog with toggles for each category
 * 4. User accepts/rejects each category
 * 5. Client decrypts and sends accepted data to server
 * 6. Server caches data for AI processing (chat-specific, auto-evicted)
 *
 * The request is stored in chat history so users can respond hours/days later.
 */

import { withAutoMemoryIds, type MemoryRequestContent } from "../utils/appMemoryRequests";
import { formatDisplayName, getAppGradient } from "./appSettingsRequestPolicy";
import {
  decideConfirmOutcome, decideRequestAnswered, decideRequestCategories, decideRequestMessage, decideResponseCategories,
  decideResponseContent, decideSelectedEntryIds, decideSelectedKeys,
} from "./appSettingsRequestDecisions";
import type { ChatSynchronizationService } from "./chatSyncService";
import { notificationStore } from "../stores/notificationStore";
import { notificationBodyFor } from "./chatSyncUpdatesPolicy";
import { notificationBodyText } from "./notificationBodyText";
import { activeChatStore } from "../stores/activeChatStore";
import { userProfile } from "../stores/userProfile";
import { chatDB } from "./db";
import { chatKeyManager } from "./encryption/ChatKeyManager";
import { dispatchEmbedFullscreen } from "./embedFullscreenController";
import { ensureChatKeySafeForWrite } from "./chatKeyWriteGuard";
import { isChatVisiblyActive } from "./chatNotificationVisibility";
import { claimChatMessageNotification } from "./chatMessageNotificationReceipt";
import { encryptWithChatKey } from "./encryption/MessageEncryptor";
import { decryptWithMasterKey } from "./encryption/MetadataEncryptor";
import { aiTypingStore } from "../stores/aiTypingStore";
import { get } from "svelte/store";
import type { Message } from "../types/chat";
import { text } from "../i18n/translations";
import { markDeviceReceivedFreeTestingCreditsFromNotification } from "../stores/serverStatusStore";
import { getWorkspaceCacheIdentity } from "./workspaceQueryCache";
import { registerWorkspaceCacheClear } from "./workspaceCacheLifecycle";
import {
  MEMORY_RESPONSE_APP_ID, decideMemoryRequest, isMemoryRequestKey, loadLocalMemoryDocuments, memoryDialogKey,
  memoryIdsFromRequestedKeys, memoryResponseEntry,
} from "./memoryDocumentRequest";
import {
  defaultReferenceReaders, lookupReferenceLabels, memoryEntryWithReferences, memoryReferencesOf, referenceEntryId,
} from "./memoryReferences";

/**
 * Pending system-message queue for cross-device sync.
 *
 * System messages (e.g., insufficient-credits rejections) arrive via
 * `new_system_message` broadcast from another device.  Two race conditions
 * can prevent them from being safely saved immediately:
 *
 * 1. The chat doesn't exist locally yet — `handleNewSystemMessageImpl`
 *    previously just dropped the message with a console.warn.
 * 2. The chat exists but the chat key is not yet in the in-memory cache —
 *    calling `chatDB.saveMessage()` would trigger `getOrGenerateChatKey()`,
 *    which generates a random throwaway key and caches it.  All future
 *    decryption attempts use the wrong key → "[Content decryption failed]".
 *
 * Solution: buffer the system message here and flush it through
 * `chatDB.saveMessage()` only after both the chat exists AND the correct
 * key is in the in-memory cache.  `flushPendingSystemMessagesForChat()` must
 * be called from every code-path that establishes the chat key.
 */
const _pendingSystemMessages: Map<string, Message[]> = new Map();
registerWorkspaceCacheClear(() => _pendingSystemMessages.clear());

/**
 * Flush all pending system messages for a chat now that the key is available.
 * Safe to call multiple times — a second call is a no-op once the queue is empty.
 * Must be called AFTER the correct key has been set via `chatDB.setChatKey()`.
 */
export async function flushPendingSystemMessagesForChat(
  chatId: string,
): Promise<void> {
  const pending = _pendingSystemMessages.get(chatId);
  if (!pending || pending.length === 0) return;

  // Remove from map immediately so concurrent flushes can't double-save
  _pendingSystemMessages.delete(chatId);

  console.info(
    `[ChatSyncService:AppSettings] Flushing ${pending.length} pending system message(s) for chat ${chatId} now that key is available`,
  );
  for (const msg of pending) {
    try {
      await chatDB.saveMessage(msg);
      console.debug(
        `[ChatSyncService:AppSettings] Flushed pending system message ${msg.message_id} for chat ${chatId}`,
      );
    } catch (err) {
      console.error(
        `[ChatSyncService:AppSettings] Error flushing pending system message ${msg.message_id} for chat ${chatId}:`,
        err,
      );
    }
  }
}

/**
 * Payload structure for request_app_settings_memories WebSocket message
 */
interface RequestAppSettingsMemoriesPayload {
  request_id: string;
  chat_id: string;
  requested_keys: string[]; // Array of "app_id-item_type" format (e.g., "code-preferred_technologies")
  yaml_content: string; // YAML structure for the request (for chat history storage)
  message_id?: string; // User message ID that triggered this request (for UI display)
  memory_titles?: Record<string, string>; // {memory id: title}, fallback only
  response_transport?: "voice";
}

/**
 * Individual entry within a category for entry-level selection in the permission dialog.
 */
export interface AppSettingsMemoriesEntryInfo {
  id: string; // Entry ID
  title: string; // Display title (from is_title schema field)
  subtitle?: string; // Display subtitle (from is_subtitle schema field)
  selected: boolean; // Whether this individual entry is selected for sharing
}

/**
 * Parsed category for the permission dialog
 */
export interface AppSettingsMemoriesCategory {
  key: string; // Original key format: "app_id-item_type"
  appId: string; // App ID (e.g., "code")
  itemType: string; // Category/item type (e.g., "preferred_technologies")
  displayName: string; // Human-readable name
  entryCount: number | null; // Null means the entry count has not been loaded
  iconGradient?: string; // Optional CSS gradient for the icon background
  selected: boolean; // Whether this category is selected for sharing
  entries?: AppSettingsMemoriesEntryInfo[]; // Individual entries for entry-level selection (loaded on expand)
}

/**
 * Active permission request data (stored for the dialog)
 */
export interface PendingPermissionRequest {
  requestId: string;
  responseTransport?: "voice";
  chatId: string;
  messageId?: string; // User message ID that triggered this request (for UI display)
  categories: AppSettingsMemoriesCategory[];
  /** Auto-include memory ids to answer with the decision; persisted so a recovered dialog can re-resolve them. */
  autoMemoryIds?: string[];
  yamlContent: string;
  createdAt: number;
}

// Store for pending permission requests (keyed by request_id)
// This allows the dialog to be shown and the user to respond later
const pendingPermissionRequests = new Map<string, PendingPermissionRequest>();
export type MemoryPermissionResponse = Array<{
  app_id: string; item_key: string; content: unknown;
  /** Memory references that could not be resolved or fit the budget (never an error). */
  references_unavailable?: boolean;
}>;
// Call requests retain the ordinary consent dialog/history, but their answer
// resumes the issuing call rather than starting a second normal AI response.
// Auto-include memory documents resolved locally for a request that also needs
// the consent dialog; they are answered together with the user's choices.
const autoMemoryEntriesByRequest = new Map<string, MemoryPermissionResponse>();
const answeredMemoryRequests = new Set<string>();

/**
 * Auto-include entries to answer with the user's decision. Fresh requests use the
 * in-memory entries; a recovered dialog (reload, other device) re-resolves them
 * from the persisted ids against the local documents (current load_mode/window).
 */
async function resolveAutoMemoryEntries(requestId: string, pending?: PendingPermissionRequest): Promise<MemoryPermissionResponse> {
  const known = autoMemoryEntriesByRequest.get(requestId);
  if (known) return known;
  if (!pending?.autoMemoryIds?.length) return [];
  const decision = decideMemoryRequest(pending.autoMemoryIds, await loadLocalMemoryDocuments(pending.chatId));
  const readers = await defaultReferenceReaders();
  return Promise.all(decision.auto.map((memory) => memoryEntryWithReferences(memoryResponseEntry(memory), readers)));
}
const permissionResponseTransports = new Map<string, (entries: MemoryPermissionResponse) => Promise<void>>();
export function registerMemoryPermissionResponseTransport(requestId: string,
  transport: (entries: MemoryPermissionResponse) => Promise<void>): void {
  permissionResponseTransports.set(requestId, transport);
}
async function sendPermissionResponse(service: ChatSynchronizationService,
  chatId: string, entries: MemoryPermissionResponse,
  transport: ((entries: MemoryPermissionResponse) => Promise<void>) | undefined,
  voiceRequest: boolean): Promise<void> {
  if (transport) await transport(entries);
  else if (voiceRequest) throw new Error("Voice memory request is no longer active");
  else {
    const { sendAppSettingsMemoriesConfirmedImpl } = await import("./chatSyncServiceSenders");
    await sendAppSettingsMemoriesConfirmedImpl(service, chatId, entries);
  }
}

/**
 * Notification IDs for the "inactive chat needs permission" banners.
 * Keyed by request_id so each pending request has at most one notification.
 */
const permissionNotificationIds = new Map<string, string>();

/**
 * activeChatStore unsubscribe functions for each pending notification.
 * When the user navigates to the target chat we auto-dismiss the banner.
 * Keyed by request_id.
 */
const permissionNotificationUnsubs = new Map<string, () => void>();

/**
 * Dismiss the "inactive chat needs permission" notification for a given request_id
 * and clean up the store subscription.
 * Safe to call multiple times (idempotent).
 */
function dismissPermissionNotification(requestId: string): void {
  const notifId = permissionNotificationIds.get(requestId);
  if (notifId) {
    notificationStore.removeNotification(notifId);
    permissionNotificationIds.delete(requestId);
  }

  const unsub = permissionNotificationUnsubs.get(requestId);
  if (unsub) {
    unsub();
    permissionNotificationUnsubs.delete(requestId);
  }
}

/**
 * Get a pending permission request by ID
 */
export function getPendingPermissionRequest(
  requestId: string,
): PendingPermissionRequest | undefined {
  return pendingPermissionRequests.get(requestId);
}

/**
 * Get all pending permission requests for a chat
 */
export function getPendingPermissionRequestsForChat(
  chatId: string,
): PendingPermissionRequest[] {
  const requests: PendingPermissionRequest[] = [];
  pendingPermissionRequests.forEach((request) => {
    if (request.chatId === chatId) {
      requests.push(request);
    }
  });
  return requests;
}

/**
 * Remove a pending permission request
 */
export function removePendingPermissionRequest(requestId: string): void {
  pendingPermissionRequests.delete(requestId);
  permissionResponseTransports.delete(requestId);
}

export { formatDisplayName, getAppGradient };

/**
 * Populate individual entry info for categories so the permission dialog
 * can show expandable entry-level selection. Only personal Memory documents
 * (`openmates:memories`) carry entries; app-specific typed memories no longer exist,
 * and dialog entries for `memory-<id>` requests are prepared by the memory request flow.
 */
async function populateCategoryEntries(
  categories: AppSettingsMemoriesCategory[],
): Promise<void> {
  for (const category of categories) {
    // Memory documents list their referenced items (already prepared); nothing to load.
    if (category.appId === MEMORY_RESPONSE_APP_ID) continue;
    const entries: AppSettingsMemoriesEntryInfo[] = [];
    if (category.appId === 'openmates' && category.itemType === 'memories') {
      const { personalDocumentMemoryEntries } = await import('./ruleDocumentService');
      for (const memory of await personalDocumentMemoryEntries()) {
        entries.push({ id: memory.id, title: memory.item_key, selected: true });
      }
      category.entryCount = entries.length;
    }
    category.entries = entries;
  }
}

/**
 * Handles server request for app settings/memories.
 *
 * 1. Parse the requested keys and build categories with entry counts
 * 2. Store the request for later reference
 * 3. Dispatch event to show Permission Dialog
 * 4. User can respond immediately or hours/days later
 */
export async function handleRequestAppSettingsMemoriesImpl(
  serviceInstance: ChatSynchronizationService,
  payload: RequestAppSettingsMemoriesPayload,
  responseTransport?: (entries: MemoryPermissionResponse) => Promise<void>,
): Promise<void> {
  console.info(
    "[ChatSyncService:AppSettings] Received 'request_app_settings_memories':",
    payload,
  );

  const { request_id, chat_id, requested_keys, yaml_content } = payload;
  if (responseTransport) registerMemoryPermissionResponseTransport(request_id, responseTransport);
  const responseTransportKind = responseTransport || payload.response_transport === "voice" ? "voice" : undefined;

  if (
    !request_id ||
    !chat_id ||
    !requested_keys ||
    !Array.isArray(requested_keys) ||
    requested_keys.length === 0
  ) {
    console.error(
      "[ChatSyncService:AppSettings] Invalid request payload:",
      payload,
    );
    return;
  }

  try {
    // Guard: if we already have a response system message for this user_message_id, the user
    // already answered this request (confirmed or rejected). Drop the incoming request silently.
    // This happens when the continuation task's preprocessor re-requests the same categories
    // and the server issues a second WebSocket event for the same user_message_id.
    if (payload.message_id) {
      try {
        const existingMessages = await chatDB.getMessagesForChat(chat_id);
        const alreadyAnswered = await decideRequestAnswered(
          existingMessages
            .filter((msg) => msg.role === "system" && !!msg.content && typeof msg.content === "string")
            .map((msg) => msg.content as string),
          payload.message_id,
        );
        if (alreadyAnswered) {
          console.info(
            `[ChatSyncService:AppSettings] Dropping request ${request_id}: a response already exists for ` +
              `user_message_id=${payload.message_id} in chat ${chat_id}. Request was already answered.`,
          );
          return;
        }
      } catch (checkError) {
        // Non-fatal: if we can't check, proceed normally — worst case the user sees the dialog again
        console.warn(
          "[ChatSyncService:AppSettings] Could not check for existing response, proceeding:",
          checkError,
        );
      }
    }

    // Memory documents (`memory:<id>`): decide from LOCAL load_mode, never from the server.
    const memoryIds = memoryIdsFromRequestedKeys(requested_keys);
    const memoryCategories: AppSettingsMemoriesCategory[] = [];
    const autoMemoryIds: string[] = [];
    if (memoryIds.length > 0) {
      if (answeredMemoryRequests.has(request_id)) return;
      const decision = decideMemoryRequest(memoryIds, await loadLocalMemoryDocuments(chat_id), Date.now(), payload.memory_titles);
      const readers = await defaultReferenceReaders();
      const autoEntries = await Promise.all(decision.auto.map((memory) => memoryEntryWithReferences(memoryResponseEntry(memory), readers)));
      for (const memory of decision.ask) {
        // Ask-first approval lists the referenced items by title (unavailable ones are marked).
        const labels = await lookupReferenceLabels(memoryReferencesOf(memory.document), readers);
        memoryCategories.push({
          key: memoryDialogKey(memory.id), appId: MEMORY_RESPONSE_APP_ID, itemType: memory.id,
          displayName: memory.title, entryCount: 1, iconGradient: getAppGradient(MEMORY_RESPONSE_APP_ID), selected: true,
          ...(labels.length ? { entries: labels.map((label) => ({
            id: referenceEntryId(label.reference), title: label.title, subtitle: label.reference.kind, selected: true,
          })) } : {}),
        });
      }
      autoMemoryIds.push(...decision.auto.map((memory) => memory.id));
      if (autoEntries.length > 0) autoMemoryEntriesByRequest.set(request_id, autoEntries);
      const needsDialog = memoryCategories.length > 0 || requested_keys.some((key) => !isMemoryRequestKey(key));
      if (!needsDialog) {
        answeredMemoryRequests.add(request_id);
        autoMemoryEntriesByRequest.delete(request_id);
        if (autoEntries.length > 0) {
          const { anonymizeMemoryEntries } = await import("./rustCore/memory/memoryPrivacy");
          const anonymized = await anonymizeMemoryEntries(chat_id, autoEntries);
          await sendPermissionResponse(serviceInstance, chat_id, anonymized.entries as MemoryPermissionResponse, responseTransport, !!responseTransportKind);
          if (payload.message_id) {
            await saveAppSettingsMemoriesResponseMessage(serviceInstance, chat_id, payload.message_id, "included",
              autoEntries.map(({ app_id, item_key }) => ({ appId: app_id, itemType: item_key, entryCount: 1 })),
              anonymized.addedMappings);
          }
        } else {
          await sendPermissionResponse(serviceInstance, chat_id, [], responseTransport, !!responseTransportKind);
        }
        removePendingPermissionRequest(request_id);
        return;
      }
    }

    // Get entry counts from IndexedDB to show in the dialog
    const entryCounts = await chatDB.getAppSettingsMemoriesEntryCounts();
    if (requested_keys.includes('openmates-memories')) {
      const { personalDocumentMemoryEntries } = await import('./ruleDocumentService');
      const count = (await personalDocumentMemoryEntries()).length;
      entryCounts.set('openmates-memories', (entryCounts.get('openmates-memories') ?? 0) + count);
    }

    // Categories for well-formed keys that have stored entries (memory-document keys are handled above).
    const plan = await decideRequestCategories(requested_keys.filter((requested) => !isMemoryRequestKey(requested)), entryCounts);
    const categories: AppSettingsMemoriesCategory[] = plan.categories;
    const validKeys = plan.validKeys;

    for (const category of memoryCategories) { categories.push(category); validKeys.push(category.key); }

    if (categories.length === 0) {
      console.warn(
        "[ChatSyncService:AppSettings] No valid categories found in request, skipping dialog",
      );
      if (responseTransport) { await responseTransport([]); removePendingPermissionRequest(request_id); }
      return;
    }

    // Populate individual entry info for each category (for entry-level selection in the dialog)
    // IMPORTANT: If this fails, categories will have no entry-level info (only category-level)
    try {
      await populateCategoryEntries(categories);
      console.info(
        `[ChatSyncService:AppSettings] Successfully populated entries for ${categories.length} categories`,
      );
    } catch (populateError) {
      console.error(
        "[ChatSyncService:AppSettings] Failed to populate category entries. Dialog will only show category-level selection:",
        populateError,
      );
      // Initialize entries as empty array for each category so the UI can still work
      for (const category of categories) {
        if (!category.entries) {
          category.entries = [];
        }
      }
    }

    console.info(
      `[ChatSyncService:AppSettings] Built ${categories.length} categories for permission dialog`,
    );

    // Clear the typing indicator - AI processing is now paused waiting for user input
    // The server has sent this request because it needs user permission before continuing
    const currentTypingStatus = get(aiTypingStore);
    if (
      currentTypingStatus.chatId === chat_id &&
      currentTypingStatus.isTyping
    ) {
      console.info(
        `[ChatSyncService:AppSettings] Clearing typing indicator for chat ${chat_id} - waiting for user permission`,
      );
      aiTypingStore.reset();
    }

    // Clear the active AI task so the stop button disappears
    // The task is paused waiting for user input - it's not actively processing
    const taskInfo = serviceInstance.activeAITasks.get(chat_id);
    const taskMatchesPermissionRequest = taskInfo?.userMessageId === payload.message_id;
    if (taskMatchesPermissionRequest) {
      console.info(
        `[ChatSyncService:AppSettings] Clearing active AI task ${taskInfo.taskId} for chat ${chat_id} - waiting for user permission`,
      );
      serviceInstance.activeAITasks.delete(chat_id);
    }
    serviceInstance.dispatchEvent(
      new CustomEvent("aiTaskEnded", {
        detail: {
          chatId: chat_id,
          taskId: taskMatchesPermissionRequest ? taskInfo.taskId : undefined,
          userMessageId: payload.message_id,
          status: "waiting_for_permission",
        },
      }),
    );

    // Update user message status from 'processing' to 'waiting_for_user' since we're waiting for input
    // This shows "Waiting for you..." in the sidebar and typing indicator instead of "Processing..."
    //
    // IMPORTANT: Use updateMessageStatus() NOT getMessage()→spread→saveMessage().
    // saveMessage() calls encryptMessageFields() → getOrGenerateChatKey(). If the chat key
    // is transiently absent from the in-memory cache, getOrGenerateChatKey() silently
    // generates a new random key and re-encrypts the message with it — while
    // encrypted_chat_key still holds the original key. This causes "[Content decryption
    // failed]" on the sender's device. updateMessageStatus() patches only the status field
    // in-place via a raw IndexedDB transaction with no encryption involved.
    if (payload.message_id) {
      try {
        const userMessage = await chatDB.getMessage(payload.message_id);
        if (userMessage && userMessage.status === "processing") {
          await chatDB.updateMessageStatus(
            payload.message_id,
            "waiting_for_user",
          );
          console.info(
            `[ChatSyncService:AppSettings] Updated user message ${payload.message_id} status from 'processing' to 'waiting_for_user'`,
          );

          // Dispatch event to update UI immediately
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("messageStatusUpdated", {
                detail: {
                  messageId: payload.message_id,
                  status: "waiting_for_user",
                  chatId: chat_id,
                },
              }),
            );
          }
        }
      } catch (msgError) {
        console.warn(
          `[ChatSyncService:AppSettings] Could not update user message status:`,
          msgError,
        );
      }
    }

    // Persist the request as a system message in chat history.
    // This ensures the request survives logout/login and cross-device sync.
    // ChatHistory.svelte will detect "unpaired" requests (no matching response)
    // and re-show the permission dialog automatically.
    if (payload.message_id) {
      try {
        await saveAppSettingsMemoriesRequestMessage(
          serviceInstance,
          chat_id,
          payload.message_id,
          request_id,
          validKeys,
          categories.map((cat) => ({
            appId: cat.appId,
            itemType: cat.itemType,
            entryCount: cat.entryCount,
          })),
          responseTransportKind,
          autoMemoryIds,
        );
        console.info(
          `[ChatSyncService:AppSettings] Persisted request ${request_id} as system message for message ${payload.message_id}`,
        );
      } catch (saveError) {
        console.error(
          "[ChatSyncService:AppSettings] Error saving request system message:",
          saveError,
        );
        // Continue - dialog can still show from in-memory state even if persistence fails
      }
    }

    // Store the pending request in-memory for immediate dialog display
    // NOTE: This in-memory Map will be removed in a follow-up task once ChatHistory.svelte
    // drives the dialog from the persisted system message instead
    const pendingRequest: PendingPermissionRequest = {
      requestId: request_id,
      responseTransport: responseTransportKind,
      chatId: chat_id,
      messageId: payload.message_id, // User message that triggered this request
      categories,
      yamlContent: yaml_content || "",
      createdAt: Date.now(),
    };
    pendingPermissionRequests.set(request_id, pendingRequest);

    // Dispatch event to show the Permission Dialog
    // The ActiveChat component or a global listener should handle this event
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("showAppSettingsMemoriesPermissionDialog", {
          detail: pendingRequest,
        }),
      );
      console.info(
        `[ChatSyncService:AppSettings] Dispatched showAppSettingsMemoriesPermissionDialog event for request ${request_id}`,
      );
    }

    // Show a persistent notification banner when the request arrives for a chat the user
    // isn't currently viewing. Without this the event fires into the void — the dialog
    // component only listens while that chat is open, so the user would never know.
    const activeChatId = activeChatStore.get();
    if (activeChatId !== chat_id) {
      const notifId = notificationStore.addNotificationWithOptions("info", {
        message: "A conversation is waiting for your permission to continue",
        duration: 0, // Persistent — user must act or navigate to the target chat
        dismissible: true,
        actionLabel: "View",
        onAction: () => {
          activeChatStore.setActiveChat(chat_id);
          // Navigation to the chat causes the dialog to appear; dismiss the banner
          dismissPermissionNotification(request_id);
        },
      });
      permissionNotificationIds.set(request_id, notifId);

      // Also auto-dismiss if the user navigates to the target chat by any other means
      // (e.g., clicking the chat directly in the sidebar).
      const unsub = activeChatStore.subscribe((currentChatId) => {
        if (currentChatId === chat_id) {
          dismissPermissionNotification(request_id);
        }
      });
      permissionNotificationUnsubs.set(request_id, unsub);

      console.info(
        `[ChatSyncService:AppSettings] Showing inactive-chat permission notification (request ${request_id}, target chat ${chat_id})`,
      );
    }
  } catch (error) {
    console.error(
      "[ChatSyncService:AppSettings] Error handling app settings/memories request:",
      error,
    );
    notificationStore.addNotification(
      "error",
      "Failed to process app settings/memories request",
      5000,
    );
  }
}

/**
 * Handle user confirmation of app settings/memories sharing.
 * Called when user clicks "Include" in the Permission Dialog.
 *
 * 1. Load and decrypt the selected app settings/memories entries
 * 2. Send decrypted data to server via WebSocket
 * 3. Server caches data for AI processing
 * 4. Create a system message with response metadata (synced to server for cross-device display)
 *
 * The request data is retrieved from the permission store (which may have been populated
 * from the in-memory Map for fresh requests, or from a recovered system message after
 * session recovery). The in-memory Map is checked as a fallback.
 */
export async function handlePermissionDialogConfirm(
  serviceInstance: ChatSynchronizationService,
  requestId: string,
  selectedKeys: string[],
  selectedEntryIdsByCategory?: Map<string, string[] | null>,
): Promise<void> {
  // Try in-memory Map first (fresh request), fall back to permission store (recovered request)
  let pendingRequest = pendingPermissionRequests.get(requestId);
  if (!pendingRequest) {
    // Request was recovered from system message - build from the store
    const { appSettingsMemoriesPermissionStore } =
      await import("../stores/appSettingsMemoriesPermissionStore");
    const { get: getStoreValue } = await import("svelte/store");
    const storeState = getStoreValue(appSettingsMemoriesPermissionStore);
    if (
      storeState.currentRequest &&
      storeState.currentRequest.requestId === requestId
    ) {
      pendingRequest = storeState.currentRequest;
      console.info(
        `[ChatSyncService:AppSettings] Using permission store for recovered request ${requestId}`,
      );
    }
  }
  if (!pendingRequest) {
    console.error(
      `[ChatSyncService:AppSettings] No pending request found for ID: ${requestId}`,
    );
    return;
  }

  const { chatId, messageId, categories } = pendingRequest;
  // Capture before asynchronous decryption: removing a completed callback must
  // never turn a second click into an ordinary chat inference continuation.
  const responseTransport = permissionResponseTransports.get(requestId);
  const voiceRequest = pendingRequest.responseTransport === "voice" || !!responseTransport;

  try {
    if (voiceRequest && !responseTransport) throw new Error("Voice memory request is no longer active");
    console.info(
      `[ChatSyncService:AppSettings] Processing confirmation for ${selectedKeys.length} selected categories`,
    );

    // Load and decrypt entries for selected categories
    const appSettingsMemories: MemoryPermissionResponse = [];

    // Build metadata for selected categories (for UI display)
    const selectedCategories = categories.filter((cat) =>
      selectedKeys.includes(cat.key),
    );

    for (const { key, appId, itemType, route } of await decideSelectedKeys(selectedKeys)) {

      // Check if specific entries were selected for this category
      // null means "all entries" (no entry-level filtering)
      const selectedEntryIds = selectedEntryIdsByCategory?.get(key) ?? null;

      const memoryId = route === "memory" ? itemType : null;
      if (memoryId !== null) {
        // Re-decide locally at response time: only ask_first, in-window memories may be released.
        const decision = decideMemoryRequest([memoryId], await loadLocalMemoryDocuments(chatId));
        const readers = await defaultReferenceReaders();
        for (const memory of decision.ask) {
          // Deselected references are neither resolved nor searchable.
          appSettingsMemories.push(await memoryEntryWithReferences(memoryResponseEntry(memory), readers,
            (reference) => selectedEntryIds === null || selectedEntryIds.includes(referenceEntryId(reference))));
        }
        continue;
      }

      if (route === "personal_memories") {
        const { personalDocumentMemoryEntries } = await import('./ruleDocumentService');
        const personalEntries = await personalDocumentMemoryEntries();
        const releasedIds = new Set(await decideSelectedEntryIds(personalEntries.map((entry) => entry.id), selectedEntryIds));
        for (const entry of personalEntries) {
          if (releasedIds.has(entry.id)) {
            appSettingsMemories.push({ app_id: appId, item_key: itemType, content: entry.item_value });
          }
        }
      }

      // Get entries for this category
      const entries = await chatDB.getAppSettingsMemoriesEntriesByAppAndType(
        appId,
        itemType,
      );

      const releasedEntryIds = new Set(await decideSelectedEntryIds(entries.map((entry) => entry.id), selectedEntryIds));
      for (const entry of entries) {
        // Entry-level selection: skip entries that weren't selected
        if (!releasedEntryIds.has(entry.id)) {
          continue;
        }

        try {
          // Decrypt the entry content
          const decryptedJson = await decryptWithMasterKey(
            entry.encrypted_item_json,
          );
          if (decryptedJson) {
            const content = JSON.parse(decryptedJson);
            // IMPORTANT: Use itemType (human-readable like 'preferred_tech') NOT entry.item_key (hash)
            // The server cache lookup uses the human-readable key from preprocessing LLM output
            appSettingsMemories.push({
              app_id: appId,
              item_key: itemType,
              content,
            });
          }
        } catch (decryptError) {
          console.error(
            `[ChatSyncService:AppSettings] Failed to decrypt entry ${entry.id}:`,
            decryptError,
          );
        }
      }
    }

    const autoMemoryEntries = await resolveAutoMemoryEntries(requestId, pendingRequest);
    appSettingsMemories.push(...autoMemoryEntries);

    const outcome = await decideConfirmOutcome(appSettingsMemories.length, voiceRequest, !!messageId);
    if (outcome.kind === "empty") {
      console.warn(
        "[ChatSyncService:AppSettings] No entries to send after decryption",
      );
      if (outcome.sendEmpty) {
        await sendPermissionResponse(serviceInstance, chatId, [], responseTransport, true);
        if (outcome.saveRejected && messageId) await saveAppSettingsMemoriesResponseMessage(serviceInstance, chatId, messageId, "rejected");
      }
      removePendingPermissionRequest(requestId);
      dismissPermissionNotification(requestId);
      return;
    }

    // Import and call the sender function
    console.info(
      `[ChatSyncService:AppSettings] About to send ${appSettingsMemories.length} entries to server...`,
    );
    // Decision D-5: every released body is anonymized by the core before it leaves.
    const { anonymizeMemoryEntries } = await import("./rustCore/memory/memoryPrivacy");
    const anonymized = await anonymizeMemoryEntries(chatId, appSettingsMemories);
    await sendPermissionResponse(serviceInstance, chatId, anonymized.entries as MemoryPermissionResponse, responseTransport, voiceRequest);
    autoMemoryEntriesByRequest.delete(requestId);
    answeredMemoryRequests.add(requestId);

    console.info(
      `[ChatSyncService:AppSettings] Successfully sent ${appSettingsMemories.length} entries to server`,
    );

    // Create system message with response metadata (synced to server for cross-device display)
    // This stores ONLY essential metadata (appId, itemType, entryCount), NOT display info or actual content
    // Display name and icon are loaded client-side based on appId and itemType
    if (messageId) {
      try {
        const categoryMetadata: AppSettingsMemoriesResponseCategory[] =
          await decideResponseCategories(selectedCategories, appSettingsMemories);

        await saveAppSettingsMemoriesResponseMessage(
          serviceInstance,
          chatId,
          messageId,
          "included",
          categoryMetadata,
          anonymized.addedMappings,
        );
        console.info(
          `[ChatSyncService:AppSettings] Created system message for 'included' action on message ${messageId}`,
        );
      } catch (saveError) {
        console.error(
          "[ChatSyncService:AppSettings] Error saving response message:",
          saveError,
        );
      }
    }

    // Clean up the pending request
    removePendingPermissionRequest(requestId);
    dismissPermissionNotification(requestId);

    // Notify user
    notificationStore.addNotification(
      "success",
      "memories shared with assistant",
      3000,
    );
  } catch (error) {
    console.error(
      "[ChatSyncService:AppSettings] Error processing permission confirmation:",
      error,
    );
    notificationStore.addNotification(
      "error",
      "Failed to share app memories",
      5000,
    );
  }
}

/**
 * Handle user exclusion of app settings/memories sharing.
 * Called when user clicks "Reject all" in the Permission Dialog.
 * Creates a system message with 'rejected' action (synced to server for cross-device display).
 *
 * IMPORTANT: Sends an empty app_settings_memories array to the server, which triggers
 * the AI continuation task to process the request WITHOUT the app settings/memories.
 * The server's app_settings_memories_confirmed_handler detects is_rejection=true
 * when the array is empty and continues processing accordingly.
 *
 * The request data is retrieved from the in-memory Map (fresh request) or from
 * the permission store (recovered request from system message).
 */
export async function handlePermissionDialogExclude(
  serviceInstance: ChatSynchronizationService,
  requestId: string,
): Promise<void> {
  // Try in-memory Map first (fresh request), fall back to permission store (recovered request)
  let pendingRequest = pendingPermissionRequests.get(requestId);
  if (!pendingRequest) {
    const { appSettingsMemoriesPermissionStore } =
      await import("../stores/appSettingsMemoriesPermissionStore");
    const { get: getStoreValue } = await import("svelte/store");
    const storeState = getStoreValue(appSettingsMemoriesPermissionStore);
    if (
      storeState.currentRequest &&
      storeState.currentRequest.requestId === requestId
    ) {
      pendingRequest = storeState.currentRequest;
      console.info(
        `[ChatSyncService:AppSettings] Using permission store for recovered request ${requestId}`,
      );
    }
  }

  const responseTransport = permissionResponseTransports.get(requestId);
  const voiceRequest = pendingRequest?.responseTransport === "voice" || !!responseTransport;

  console.info(
    `[ChatSyncService:AppSettings] User rejected app settings/memories for request ${requestId}`,
  );

  // CRITICAL: Send empty array to server to trigger continuation WITHOUT app settings/memories
  // The server handler detects is_rejection=true when the array is empty and continues processing
  if (pendingRequest?.chatId) {
    try {
      // Rejected ask_first memories send no content; auto_include ones were already approved by their mode.
      const autoEntries = await resolveAutoMemoryEntries(requestId, pendingRequest);
      await sendPermissionResponse(serviceInstance, pendingRequest.chatId, autoEntries, responseTransport, voiceRequest);
      autoMemoryEntriesByRequest.delete(requestId);
      answeredMemoryRequests.add(requestId);
      console.info(
        `[ChatSyncService:AppSettings] Sent rejection (empty array) to server for chat ${pendingRequest.chatId}`,
      );
    } catch (sendError) {
      console.error(
        "[ChatSyncService:AppSettings] Error sending rejection to server:",
        sendError,
      );
    }
  }

  // Create system message with response metadata (synced to server for cross-device display)
  if (pendingRequest?.messageId && pendingRequest?.chatId) {
    try {
      await saveAppSettingsMemoriesResponseMessage(
        serviceInstance,
        pendingRequest.chatId,
        pendingRequest.messageId,
        "rejected",
      );
      console.info(
        `[ChatSyncService:AppSettings] Created system message for 'rejected' action on message ${pendingRequest.messageId}`,
      );
    } catch (saveError) {
      console.error(
        "[ChatSyncService:AppSettings] Error saving rejected response message:",
        saveError,
      );
    }
  }

  removePendingPermissionRequest(requestId);
  dismissPermissionNotification(requestId);
}

/**
 * Locally dismiss the permission dialog without sending a WebSocket rejection to the server.
 *
 * This is used when the user sends a follow-up message while a permission dialog is pending.
 * Instead of sending an explicit rejection (which would trigger a server-side continuation task
 * and produce a SEPARATE AI response), we only:
 * 1. Create a "rejected" system message in the local chat history (for UI display)
 * 2. Clear the permission dialog UI
 * 3. Remove the pending request from the in-memory Map
 *
 * The server's main_processor.py already handles auto-rejecting the pending context when it
 * receives the new message (deletes from Redis + sends dismiss event). By not sending the
 * WebSocket rejection, we avoid triggering _trigger_continuation which would create a duplicate
 * AI response alongside the response from the new message.
 *
 * The request data is retrieved from the in-memory Map (fresh request) or from
 * the permission store (recovered request from system message).
 */
export async function handlePermissionDialogLocalDismiss(
  serviceInstance: ChatSynchronizationService,
  requestId: string,
): Promise<void> {
  // Try in-memory Map first (fresh request), fall back to permission store (recovered request)
  let pendingRequest = pendingPermissionRequests.get(requestId);
  if (!pendingRequest) {
    const { appSettingsMemoriesPermissionStore } =
      await import("../stores/appSettingsMemoriesPermissionStore");
    const { get: getStoreValue } = await import("svelte/store");
    const storeState = getStoreValue(appSettingsMemoriesPermissionStore);
    if (
      storeState.currentRequest &&
      storeState.currentRequest.requestId === requestId
    ) {
      pendingRequest = storeState.currentRequest;
      console.info(
        `[ChatSyncService:AppSettings] Using permission store for recovered request ${requestId}`,
      );
    }
  }

  console.info(
    `[ChatSyncService:AppSettings] Locally dismissing permission dialog for request ${requestId} ` +
      `(user sent follow-up message - server will auto-reject pending context)`,
  );

  if (pendingRequest?.chatId) {
    const transport = permissionResponseTransports.get(requestId);
    if (transport) await sendPermissionResponse(serviceInstance, pendingRequest.chatId, [], transport, true);
  }

  // Create system message with "rejected" metadata (synced to server for cross-device display)
  // This ensures the "Rejected memories request." badge shows under the original user message
  if (pendingRequest?.messageId && pendingRequest?.chatId) {
    try {
      await saveAppSettingsMemoriesResponseMessage(
        serviceInstance,
        pendingRequest.chatId,
        pendingRequest.messageId,
        "rejected",
      );
      console.info(
        `[ChatSyncService:AppSettings] Created system message for locally dismissed request on message ${pendingRequest.messageId}`,
      );
    } catch (saveError) {
      console.error(
        "[ChatSyncService:AppSettings] Error saving locally dismissed response message:",
        saveError,
      );
    }
  }

  // Remove from pending requests (no WebSocket send - server handles its own cleanup)
  removePendingPermissionRequest(requestId);
  dismissPermissionNotification(requestId);

  // Clear the dialog UI
  const { appSettingsMemoriesPermissionStore } =
    await import("../stores/appSettingsMemoriesPermissionStore");
  appSettingsMemoriesPermissionStore.clear();
}

/**
 * Category metadata for app settings/memories request.
 * Simplified structure - display name and icon are loaded client-side based on appId and itemType.
 */
export interface AppSettingsMemoriesRequestCategory {
  appId: string; // e.g., "code"
  itemType: string; // e.g., "preferred_technologies" (without app prefix)
  entryCount: number | null; // Null means this client's count is unavailable
}

/**
 * Content structure for app settings/memories REQUEST system message.
 * This is JSON-stringified and stored in the message content field.
 *
 * Persisting the request as a system message means it survives logout/login,
 * cross-device sync, and browser refreshes. ChatHistory.svelte can then detect
 * "unpaired" requests (no matching response system message) to re-show the dialog.
 */
export type AppSettingsMemoriesRequestContent = MemoryRequestContent;

/**
 * Category metadata for app settings/memories response.
 * Simplified structure - display name and icon are loaded client-side based on appId and itemType.
 */
export interface AppSettingsMemoriesResponseCategory {
  appId: string; // e.g., "code"
  itemType: string; // e.g., "preferred_technologies" (without app prefix)
  entryCount: number; // Number of entries included
}

/**
 * Content structure for app settings/memories response system message
 * This is JSON-stringified and stored in the message content field
 */
export interface AppSettingsMemoriesResponseContent {
  type: "app_settings_memories_response";
  user_message_id: string;
  action: "included" | "rejected";
  categories?: AppSettingsMemoriesResponseCategory[];
  /** Mappings of anonymized Memory bodies (restores placeholders the model echoes). */
  pii_mappings?: Array<{ placeholder: string; original: string; type: string }>;
}

/**
 * Create and save a system message for app settings/memories response.
 * This message is stored in IndexedDB and synced to the server for cross-device display.
 *
 * IMPORTANT: System messages are encrypted client-side with the chat key (zero-knowledge architecture)
 * just like regular messages. The server stores the encrypted content directly in Directus
 * and can only decrypt using the vault key for AI processing if needed.
 *
 * @param serviceInstance - The ChatSynchronizationService instance
 * @param chatId - The chat ID
 * @param userMessageId - The user message ID that triggered the request
 * @param action - 'included' or 'rejected'
 * @param categories - Category metadata (only for 'included' action)
 */
async function saveAppSettingsMemoriesResponseMessage(
  serviceInstance: ChatSynchronizationService,
  chatId: string,
  userMessageId: string,
  action: "included" | "rejected",
  categories?: AppSettingsMemoriesResponseCategory[],
  piiMappings: unknown[] = [],
): Promise<void> {
  // Import required utilities
  const { generateUUID } = await import("../message_parsing/utils");
  const { webSocketService } = await import("./websocketService");

  // Generate unique message ID (format: last 10 chars of chat_id + uuid)
  const chatIdSuffix = chatId.slice(-10);
  const messageId = `${chatIdSuffix}-${generateUUID()}`;

  const decidedContent = await decideResponseContent(userMessageId, action, categories);
  // Mappings of the anonymized Memory bodies travel inside the chat-key-encrypted content.
  const contentString = piiMappings.length === 0 ? decidedContent
    : JSON.stringify({ ...JSON.parse(decidedContent), pii_mappings: piiMappings });

  // Get chat key for encryption (zero-knowledge architecture)
  const chatKey = await chatKeyManager.getKey(chatId);
  if (!chatKey) {
    console.error(
      `[ChatSyncService:AppSettings] No chat key found for chat ${chatId}, cannot encrypt system message`,
    );
    throw new Error(`No chat key found for chat ${chatId}`);
  }
  if (
    !(await ensureChatKeySafeForWrite(
      chatId,
      chatKey,
      "app settings response system message encryption",
    ))
  ) {
    throw new Error(`Unsafe chat key for chat ${chatId}`);
  }

  // Encrypt content with chat key (same as regular messages)
  const encryptedContent = await encryptWithChatKey(contentString, chatKey);
  if (!encryptedContent) {
    console.error(
      `[ChatSyncService:AppSettings] Failed to encrypt system message content`,
    );
    throw new Error("Failed to encrypt system message content");
  }

  // Create the system message
  const now = Math.floor(Date.now() / 1000);
  const systemMessage = {
    message_id: messageId,
    chat_id: chatId,
    role: "system" as const,
    content: contentString,
    created_at: now,
    status: "sending" as const,
    encrypted_content: encryptedContent, // Pre-encrypted with chat key
  };

  // Save to IndexedDB (already has encrypted_content, won't re-encrypt)
  await chatDB.saveMessage(systemMessage);
  console.debug(
    `[ChatSyncService:AppSettings] Saved system message ${messageId} to IndexedDB`,
  );

  // Send ENCRYPTED content to server for persistence and cross-device sync
  // Server stores this directly in Directus without re-encryption (zero-knowledge)
  const payload = {
    chat_id: chatId,
    message: {
      message_id: messageId,
      role: "system",
      encrypted_content: encryptedContent, // Send encrypted, not plaintext!
      created_at: now,
    },
  };

  try {
    await webSocketService.sendMessage("chat_system_message_added", payload);

    // Update message status to synced
    const syncedMessage = { ...systemMessage, status: "synced" as const };
    await chatDB.saveMessage(syncedMessage);

    console.debug(
      `[ChatSyncService:AppSettings] Sent system message ${messageId} to server`,
    );

    // Update the chat's last_edited_overall_timestamp so the chat moves to the top of the
    // sidebar list when a system message (app settings/memories response) is added.
    // System messages are user-facing interactions and should trigger the same sort update
    // as user/assistant messages.
    let updatedChatForDispatch: import("../types/chat").Chat | null = null;
    try {
      const chat = await chatDB.getChat(chatId);
      if (chat) {
        const updatedChat: import("../types/chat").Chat = {
          ...chat,
          last_edited_overall_timestamp: now,
          updated_at: now,
        };
        await chatDB.updateChat(updatedChat);
        updatedChatForDispatch = updatedChat;
        console.debug(
          `[ChatSyncService:AppSettings] Updated chat ${chatId} last_edited_overall_timestamp for response system message`,
        );
      }
    } catch (chatUpdateError) {
      console.warn(
        `[ChatSyncService:AppSettings] Failed to update chat timestamp for response system message:`,
        chatUpdateError,
      );
    }

    // Dispatch chatUpdated event to trigger UI refresh
    // ActiveChat listens for 'chatUpdated' with newMessage to update the chat history
    // Include chat object so Chats.svelte uses the in-place patch path (faster than full DB reload)
    serviceInstance.dispatchEvent(
      new CustomEvent("chatUpdated", {
        detail: {
          chat_id: chatId,
          type: "system_message_added",
          newMessage: syncedMessage,
          ...(updatedChatForDispatch ? { chat: updatedChatForDispatch } : {}),
        },
      }),
    );
  } catch (sendError) {
    console.error(
      `[ChatSyncService:AppSettings] Error sending system message to server:`,
      sendError,
    );
    // Message is still saved locally, will be synced later
  }
}

/**
 * Create and save a system message for app settings/memories REQUEST.
 * This message is stored in IndexedDB and synced to the server for cross-device persistence.
 *
 * By persisting the request as a system message, it survives logout/login and
 * cross-device sync. ChatHistory.svelte detects "unpaired" requests (no matching
 * response system message with the same user_message_id) to re-show the permission dialog.
 *
 * IMPORTANT: System messages are encrypted client-side with the chat key (zero-knowledge architecture)
 * just like regular messages. The server stores the encrypted content directly in Directus.
 *
 * @param serviceInstance - The ChatSynchronizationService instance
 * @param chatId - The chat ID
 * @param userMessageId - The user message ID that triggered the request
 * @param requestId - The server-assigned request ID (for WebSocket confirm/reject)
 * @param requestedKeys - Array of "app_id-item_type" format keys
 * @param categories - Parsed category metadata for dialog display
 */
export async function saveAppSettingsMemoriesRequestMessage(
  serviceInstance: ChatSynchronizationService,
  chatId: string,
  userMessageId: string,
  requestId: string,
  requestedKeys: string[],
  categories: AppSettingsMemoriesRequestCategory[],
  responseTransport?: "voice",
  autoMemoryIds: readonly string[] = [],
): Promise<void> {
  const { webSocketService } = await import("./websocketService");
  const requestMessage = await decideRequestMessage({
    requestId,
    userMessageId,
    requestedKeys,
    responseTransport,
    createdAt: Math.floor(Date.now() / 1000),
    entryCounts: new Map(categories.map(category => [`${category.appId}-${category.itemType}`, category.entryCount])),
  });
  const messageId = requestMessage.message_id;
  const contentString = withAutoMemoryIds(requestMessage.content, autoMemoryIds);

  // Get chat key for encryption (zero-knowledge architecture)
  const chatKey = await chatKeyManager.getKey(chatId);
  if (!chatKey) {
    console.error(
      `[ChatSyncService:AppSettings] No chat key found for chat ${chatId}, cannot encrypt request system message`,
    );
    throw new Error(`No chat key found for chat ${chatId}`);
  }
  if (
    !(await ensureChatKeySafeForWrite(
      chatId,
      chatKey,
      "app settings request system message encryption",
    ))
  ) {
    throw new Error(`Unsafe chat key for chat ${chatId}`);
  }

  // Encrypt content with chat key (same as regular messages)
  const encryptedContent = await encryptWithChatKey(contentString, chatKey);
  if (!encryptedContent) {
    console.error(
      `[ChatSyncService:AppSettings] Failed to encrypt request system message content`,
    );
    throw new Error("Failed to encrypt request system message content");
  }

  // Create the system message
  const now = Math.floor(Date.now() / 1000);
  const systemMessage = {
    message_id: messageId,
    chat_id: chatId,
    role: "system" as const,
    content: contentString,
    created_at: now,
    status: "sending" as const,
    encrypted_content: encryptedContent, // Pre-encrypted with chat key
  };

  // Save to IndexedDB (already has encrypted_content, won't re-encrypt)
  await chatDB.saveMessage(systemMessage);
  console.debug(
    `[ChatSyncService:AppSettings] Saved request system message ${messageId} to IndexedDB`,
  );

  // Send ENCRYPTED content to server for persistence and cross-device sync
  // Server stores this directly in Directus without re-encryption (zero-knowledge)
  const payload = {
    chat_id: chatId,
    message: {
      message_id: messageId,
      role: "system",
      encrypted_content: encryptedContent, // Send encrypted, not plaintext!
      created_at: now,
    },
  };

  try {
    await webSocketService.sendMessage("chat_system_message_added", payload);

    // Update message status to synced
    const syncedMessage = { ...systemMessage, status: "synced" as const };
    await chatDB.saveMessage(syncedMessage);

    console.debug(
      `[ChatSyncService:AppSettings] Sent system message ${messageId} to server`,
    );

    // Update the chat's last_edited_overall_timestamp so the chat moves to the top of the
    // sidebar list when a system message (app settings/memories response) is added.
    // System messages are user-facing interactions and should trigger the same sort update
    // as user/assistant messages.
    let updatedChatForDispatch: import("../types/chat").Chat | null = null;
    try {
      const chat = await chatDB.getChat(chatId);
      if (chat) {
        const updatedChat: import("../types/chat").Chat = {
          ...chat,
          last_edited_overall_timestamp: now,
          updated_at: now,
        };
        await chatDB.updateChat(updatedChat);
        updatedChatForDispatch = updatedChat;
        console.debug(
          `[ChatSyncService:AppSettings] Updated chat ${chatId} last_edited_overall_timestamp for system message`,
        );
      }
    } catch (chatUpdateError) {
      console.warn(
        `[ChatSyncService:AppSettings] Failed to update chat timestamp for system message:`,
        chatUpdateError,
      );
    }

    // Dispatch chatUpdated event to trigger UI refresh
    // ActiveChat listens for 'chatUpdated' with newMessage to update the chat history
    // Include chat object so Chats.svelte uses the in-place patch path (faster than full DB reload)
    serviceInstance.dispatchEvent(
      new CustomEvent("chatUpdated", {
        detail: {
          chat_id: chatId,
          type: "system_message_added",
          newMessage: syncedMessage,
          ...(updatedChatForDispatch ? { chat: updatedChatForDispatch } : {}),
        },
      }),
    );
  } catch (sendError) {
    console.error(
      `[ChatSyncService:AppSettings] Error sending system message to server:`,
      sendError,
    );
    // Message is saved locally, will be synced later
  }
}

/**
 * Payload structure for app_settings_memories_sync_ready WebSocket message
 */
interface AppSettingsMemoriesSyncReadyPayload {
  entries: Array<{
    id: string;
    app_id: string;
    item_key: string;
    item_type: string; // Category ID for filtering (e.g., 'preferred_technologies')
    encrypted_item_json: string;
    encrypted_app_key: string;
    created_at: number;
    updated_at: number;
    item_version: number;
    sequence_number?: number;
  }>;
  entry_count: number;
}

/**
 * Handles app settings/memories sync ready event (after Phase 3 chat sync completes).
 *
 * This function:
 * 1. Receives encrypted app settings/memories entries from server
 * 2. Stores encrypted entries in IndexedDB (encrypted with app-specific keys)
 * 3. Handles conflict resolution based on item_version (higher version wins)
 * 4. Dispatches event to notify Apps components
 *
 * **Zero-Knowledge Architecture**: All entries remain encrypted in IndexedDB.
 * Decryption happens on-demand when needed for display in Apps settings or chat context.
 */
export async function handleAppSettingsMemoriesSyncReadyImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AppSettingsMemoriesSyncReadyPayload,
): Promise<void> {
  console.info(
    "[ChatSyncService:AppSettings] Received 'app_settings_memories_sync_ready':",
    {
      entry_count: payload.entry_count,
      entries_received: payload.entries?.length || 0,
    },
  );

  const { entries } = payload;

  if (!entries || !Array.isArray(entries)) {
    console.error(
      "[ChatSyncService:AppSettings] Invalid sync payload - entries is not an array:",
      payload,
    );
    return;
  }

  try {
    // Store encrypted app settings/memories entries in IndexedDB
    // The storeAppSettingsMemoriesEntries method handles conflict resolution
    // based on item_version (higher version wins, or updated_at if versions are equal)
    const owner = getWorkspaceCacheIdentity();
    const outcome = await chatDB.storeAppSettingsMemoriesEntries(entries);

    console.info(
      `[ChatSyncService:AppSettings] Successfully synced ${entries.length} app settings/memories entries`,
    );

    // Dispatch custom event to notify Apps components that sync is complete
    // This allows the Apps UI to refresh if it's currently open
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("appSettingsMemoriesSyncReady", {
          detail: {
            entry_count: entries.length,
            synced_at: Date.now(),
            // Older/unknown producers retain conservative invalidation. Neither
            // a received row count nor a skipped batch alone proves a no-op.
            privacy_snapshot_unchanged: !!owner && owner === getWorkspaceCacheIdentity()
              && Object.keys(payload).every(key => key === 'entries' || key === 'entry_count')
              && outcome?.complete === true && outcome.applied === 0,
          },
        }),
      );
    }
  } catch (error) {
    console.error(
      "[ChatSyncService:AppSettings] Error handling app settings/memories sync:",
      error,
    );
    // Don't throw - this is a non-critical sync that shouldn't block other operations
  }
}

/**
 * Payload structure for app_settings_memories_entry_stored WebSocket message
 * This is an acknowledgment from the server that it successfully stored an entry
 */
interface AppSettingsMemoriesEntryStoredPayload {
  entry_id: string;
  app_id: string;
  item_key: string;
  success: boolean;
}

/**
 * Handles acknowledgment that server stored an app settings/memories entry.
 *
 * This is sent by the server after successfully storing an entry in Directus.
 * The source device receives this as confirmation that the entry was persisted.
 *
 * This handler dispatches an event so UI components can update accordingly
 * (e.g., show a success indicator, remove pending state).
 */
export async function handleAppSettingsMemoriesEntryStoredImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AppSettingsMemoriesEntryStoredPayload,
): Promise<void> {
  console.info(
    "[ChatSyncService:AppSettings] Received 'app_settings_memories_entry_stored' acknowledgment:",
    {
      entry_id: payload.entry_id,
      app_id: payload.app_id,
      item_key: payload.item_key,
      success: payload.success,
    },
  );

  if (!payload.success) {
    console.warn(
      "[ChatSyncService:AppSettings] Server reported entry storage failed:",
      payload,
    );
    return;
  }

  // Dispatch custom event to notify UI components that the entry was successfully stored
  // This allows components to update their state (e.g., remove pending indicator)
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("appSettingsMemoriesEntryStored", {
        detail: {
          entry_id: payload.entry_id,
          app_id: payload.app_id,
          item_key: payload.item_key,
          stored_at: Date.now(),
        },
      }),
    );
  }
}

/**
 * Payload structure for app_settings_memories_entry_synced WebSocket message
 * This is received when another device creates/updates an entry
 */
interface AppSettingsMemoriesEntrySyncedPayload {
  entries: Array<{
    id: string;
    app_id: string;
    item_key: string;
    item_type: string; // Category ID for filtering (e.g., 'preferred_technologies')
    encrypted_item_json: string;
    encrypted_app_key: string;
    created_at: number;
    updated_at: number;
    item_version: number;
    sequence_number?: number;
  }>;
  entry_count: number;
  source_device: string; // Device fingerprint hash of the source device
}

/**
 * Handles app settings/memories entry synced from another device.
 *
 * When another device creates or updates an app settings/memories entry:
 * 1. Server broadcasts the encrypted entry to all other logged-in devices
 * 2. This handler receives the entry and stores it in IndexedDB
 * 3. Dispatches event to notify Apps components to refresh
 *
 * **Zero-Knowledge Architecture**: Entry remains encrypted - server never decrypts it.
 * This device decrypts on-demand when displaying in Apps settings.
 */
export async function handleAppSettingsMemoriesEntrySyncedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AppSettingsMemoriesEntrySyncedPayload,
): Promise<void> {
  console.info(
    "[ChatSyncService:AppSettings] Received 'app_settings_memories_entry_synced' from another device:",
    {
      entry_count: payload.entry_count,
      source_device: payload.source_device?.substring(0, 8) + "...",
    },
  );

  const { entries } = payload;

  if (!entries || !Array.isArray(entries) || entries.length === 0) {
    console.warn(
      "[ChatSyncService:AppSettings] Invalid entry_synced payload - no entries",
    );
    return;
  }

  try {
    // Store encrypted entries in IndexedDB
    // The storeAppSettingsMemoriesEntries method handles conflict resolution
    await chatDB.storeAppSettingsMemoriesEntries(entries);

    console.info(
      `[ChatSyncService:AppSettings] Synced ${entries.length} entries from another device`,
    );

    // Dispatch custom event to notify Apps components to refresh
    // This allows the UI to show the new entry immediately
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("appSettingsMemoriesEntrySynced", {
          detail: {
            entries: entries,
            entry_count: entries.length,
            synced_at: Date.now(),
          },
        }),
      );
    }
  } catch (error) {
    console.error(
      "[ChatSyncService:AppSettings] Error handling entry sync from other device:",
      error,
    );
  }
}

/**
 * Payload structure for dismiss_app_settings_memories_dialog WebSocket message
 * Sent when user sends a new message without responding to the permission dialog
 */
interface DismissAppSettingsMemoriesDialogPayload {
  chat_id: string;
  request_id: string;
  reason: string; // e.g., "new_message_sent"
  message_id: string; // Original message that triggered the request
}

/**
 * Handles auto-dismissal of app settings/memories permission dialog.
 *
 * This is called when user sends a new message without responding to the
 * permission dialog. The server auto-rejects the pending request and sends
 * this event to dismiss the UI.
 *
 * The UI should:
 * 1. Close the permission dialog if shown
 * 2. Update the chat message to show "rejected" state (like user clicked Reject All)
 * 3. Remove from pending requests
 */
export async function handleDismissAppSettingsMemoriesDialogImpl(
  serviceInstance: ChatSynchronizationService,
  payload: DismissAppSettingsMemoriesDialogPayload,
): Promise<void> {
  console.info(
    "[ChatSyncService:AppSettings] Received 'dismiss_app_settings_memories_dialog':",
    payload,
  );

  const { chat_id, request_id, reason, message_id } = payload;

  if (!chat_id || !request_id) {
    console.warn(
      "[ChatSyncService:AppSettings] Invalid dismiss payload:",
      payload,
    );
    return;
  }

  // Get the pending request before removing it - try in-memory Map then permission store
  let pendingRequest = pendingPermissionRequests.get(request_id);
  if (!pendingRequest) {
    const { appSettingsMemoriesPermissionStore } =
      await import("../stores/appSettingsMemoriesPermissionStore");
    const { get: getStoreValue } = await import("svelte/store");
    const storeState = getStoreValue(appSettingsMemoriesPermissionStore);
    if (
      storeState.currentRequest &&
      storeState.currentRequest.requestId === request_id
    ) {
      pendingRequest = storeState.currentRequest;
    }
  }

  // If the pending request was already removed locally (e.g., by handlePermissionDialogLocalDismiss
  // when user sent a follow-up message on THIS device), skip creating a duplicate system message
  // and notification. The local dismiss already handled everything.
  if (!pendingRequest) {
    console.info(
      `[ChatSyncService:AppSettings] Request ${request_id} already handled locally for chat ${chat_id} ` +
        `(reason: ${reason}) - skipping duplicate dismiss`,
    );

    // Still dispatch the dismiss event to clear any lingering dialog UI (defensive)
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("dismissAppSettingsMemoriesPermissionDialog", {
          detail: {
            requestId: request_id,
            chatId: chat_id,
            reason: reason,
            messageId: message_id,
          },
        }),
      );
    }
    return;
  }

  console.info(
    `[ChatSyncService:AppSettings] Auto-rejecting request ${request_id} for chat ${chat_id} ` +
      `(reason: ${reason}, original_message: ${message_id})`,
  );

  // Create system message to show "rejected" state in chat UI
  // This is identical to what happens when user clicks "Reject All"
  if (pendingRequest.messageId && pendingRequest.chatId) {
    try {
      await saveAppSettingsMemoriesResponseMessage(
        serviceInstance,
        pendingRequest.chatId,
        pendingRequest.messageId,
        "rejected", // Shows as rejected in chat UI
      );
      console.info(
        `[ChatSyncService:AppSettings] Created system message for auto-rejected request on message ${pendingRequest.messageId}`,
      );
    } catch (saveError) {
      console.error(
        "[ChatSyncService:AppSettings] Error saving auto-rejected response message:",
        saveError,
      );
    }
  }

  // Remove from pending requests
  removePendingPermissionRequest(request_id);
  dismissPermissionNotification(request_id);

  // Dispatch event to dismiss the Permission Dialog UI
  // The dialog component should listen for this and close itself
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("dismissAppSettingsMemoriesPermissionDialog", {
        detail: {
          requestId: request_id,
          chatId: chat_id,
          reason: reason,
          messageId: message_id,
        },
      }),
    );
    console.info(
      `[ChatSyncService:AppSettings] Dispatched dismissAppSettingsMemoriesPermissionDialog event for request ${request_id}`,
    );
  }

  // Show a brief notification to user explaining what happened
  // This only shows for server-initiated dismisses (e.g., from another device)
  notificationStore.addNotification(
    "info",
    "Previous data request was cancelled because you sent a new message",
    4000,
  );
}

/**
 * Payload structure for new_system_message WebSocket broadcast
 * Sent by server when a system message is added from another device
 */
interface NewSystemMessagePayload {
  event: string;
  chat_id: string;
  data: {
    message_id: string;
    role: "system";
    encrypted_content: string; // Encrypted with chat key (zero-knowledge)
    created_at: number;
    /** ID of the user message that triggered this system response (e.g., credits rejection).
     *  Used by the sidebar to fetch and display the user message content below the
     *  "Credits needed..." label. May be absent for older system messages. */
    user_message_id?: string;
    /** Status of this system message — e.g. "waiting_for_user" for credits rejection.
     *  Preserves the originating device's status so other devices show the correct UI state. */
    status?: string;
    /** Encrypted chat key when this system message is the first persisted item for a chat. */
    encrypted_chat_key?: string;
  };
  versions: {
    messages_v: number;
  };
}

/**
 * Handles new system messages broadcast from other devices.
 *
 * When another device creates a system message (like an insufficient-credits rejection
 * or app settings/memories response):
 * 1. Server broadcasts the encrypted message to all other logged-in devices
 * 2. This handler receives the message and stores it in IndexedDB
 * 3. Dispatches event to notify UI components to refresh
 *
 * **Zero-Knowledge Architecture**: Message content is encrypted with chat key.
 * Server stores but cannot decrypt. Decryption happens client-side on-demand.
 *
 * **Pending queue**: If the chat doesn't exist yet OR the chat key is not in cache,
 * the message is buffered in `_pendingSystemMessages` and flushed once both are
 * available.  This prevents the race condition where `chatDB.saveMessage()` calls
 * `getOrGenerateChatKey()` and generates a random throwaway key, causing all
 * subsequent decryption to fail with "[Content decryption failed]".
 */
export async function handleNewSystemMessageImpl(
  serviceInstance: ChatSynchronizationService,
  payload: NewSystemMessagePayload,
): Promise<void> {
  console.info(
    "[ChatSyncService:AppSettings] Received 'new_system_message' from another device:",
    {
      chat_id: payload.chat_id,
      message_id: payload.data?.message_id,
      messages_v: payload.versions?.messages_v,
      status: payload.data?.status,
      has_user_message_id: !!payload.data?.user_message_id,
    },
  );

  const { chat_id, data, versions } = payload;

  if (!chat_id || !data || !data.message_id || !data.encrypted_content) {
    console.warn(
      "[ChatSyncService:AppSettings] Invalid new_system_message payload:",
      payload,
    );
    return;
  }

  // Preserve the status from the originating device (e.g., "waiting_for_user" for
  // credits-rejection messages).  This is critical for the sidebar to show
  // "Credits needed..." instead of falling back to "Untitled Chat" on reload.
  // An omitted status is an ordinary stored system message, including call
  // lifecycle notices. Only an explicit rejection may request user action.
  const messageStatus =
    (data.status as Message["status"]) || "synced";

  // Build the system message object.
  // NOTE: Do NOT call chatDB.saveMessage() yet — it calls encryptMessageFields()
  // which calls getOrGenerateChatKey().  If the chat key is not in cache, a random
  // throwaway key is generated and cached, corrupting all future decryption for this
  // chat.  Instead, we save only after confirming the key is in cache.
  const systemMessage: Message = {
    message_id: data.message_id,
    chat_id: chat_id,
    role: "system" as const,
    encrypted_content: data.encrypted_content,
    created_at: data.created_at,
    status: messageStatus,
    ...(data.user_message_id ? { user_message_id: data.user_message_id } : {}),
  };

  const owner = getWorkspaceCacheIdentity();
  if (!owner) return;
  const isCurrent = () => owner === getWorkspaceCacheIdentity();

  try {
    let chat = await chatDB.getRawChat(chat_id);
    if (!isCurrent()) return;

    if (chat && data.encrypted_chat_key && !chat.encrypted_chat_key) {
      const receivedKey = await chatKeyManager.receiveKeyFromServer(
        chat_id,
        data.encrypted_chat_key,
      );
      if (!isCurrent()) return;
      if (receivedKey) {
        chat = { ...chat, encrypted_chat_key: data.encrypted_chat_key };
        await chatDB.updateChat(chat);
        if (!isCurrent()) return;
        console.info(
          `[ChatSyncService:AppSettings] Persisted encrypted_chat_key from system message for chat ${chat_id}`,
        );
      }
    }

    const keyInCache = Boolean(chat && await chatKeyManager.getKey(chat_id));
    if (!isCurrent()) return;

    if (!chat || !keyInCache) {
      // Queue for flush once chat+key are available (via new_chat_message or phased sync)
      const queue = _pendingSystemMessages.get(chat_id) ?? [];
      queue.push(systemMessage);
      _pendingSystemMessages.set(chat_id, queue);
      console.warn(
        `[ChatSyncService:AppSettings] Chat ${chat_id} not ready (chat=${!!chat}, keyInCache=${keyInCache}) — ` +
          `queued system message ${data.message_id} (queue length: ${queue.length}). ` +
          `Will save once chat+key are available.`,
      );
      return;
    }

    // Save to IndexedDB — key is in cache so encryptMessageFields() won't generate a bad key
    await chatDB.saveMessage(systemMessage);
    if (!isCurrent()) return;
    console.debug(
      `[ChatSyncService:AppSettings] Saved system message ${data.message_id} from other device (status=${messageStatus})`,
    );

    // Update chat's messages_v version counter AND last_edited_overall_timestamp.
    // System messages from other devices are user-facing events (e.g. credits rejection,
    // app settings/memories response) that should sort the chat to the top.
    const sysMessageTimestamp =
      data.created_at || Math.floor(Date.now() / 1000);
    const updatedChat: import("../types/chat").Chat = {
      ...chat,
      last_edited_overall_timestamp: sysMessageTimestamp,
      updated_at: Math.floor(Date.now() / 1000),
      ...(versions?.messages_v !== undefined
        ? { messages_v: versions.messages_v }
        : {}),
    };
    await chatDB.updateChat(updatedChat);
    if (!isCurrent()) return;
    console.debug(
      `[ChatSyncService:AppSettings] Updated chat ${chat_id} last_edited_overall_timestamp and messages_v for cross-device system message`,
    );

    // Dispatch chatUpdated event to trigger UI refresh.
    // Include newMessage so ActiveChat takes the direct-update path (appends to
    // currentMessages immediately) instead of the slower safety-net IndexedDB reload.
    // This is critical for cross-device permission sync: the response system message
    // must appear in the messages array so ChatHistory's unpairedRequest derived state
    // recalculates and auto-dismisses the permission dialog on the receiving device.
    serviceInstance.dispatchEvent(
      new CustomEvent("chatUpdated", {
        detail: {
          chat_id: chat_id,
          type: "system_message_synced",
          messagesUpdated: true,
          newMessage: systemMessage,
          chat: updatedChat,
        },
      }),
    );
  } catch (error) {
    console.error(
      "[ChatSyncService:AppSettings] Error handling new_system_message:",
      error,
    );
  }
}

/**
 * Payload structure for system_message_confirmed WebSocket message
 * Sent by server when a system message is successfully persisted
 */
interface SystemMessageConfirmedPayload {
  chat_id: string;
  message_id: string;
  messages_v: number;
}

/**
 * Handles confirmation that a system message was successfully persisted.
 *
 * This is called when the server confirms that a system message (like app settings/memories response)
 * has been stored in Directus. The handler:
 * 1. Updates the message status from 'sending' to 'synced' (if needed)
 * 2. Updates the chat's messages_v version counter
 * 3. Dispatches event to update UI
 */
export async function handleSystemMessageConfirmedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: SystemMessageConfirmedPayload,
): Promise<void> {
  console.info(
    "[ChatSyncService:AppSettings] Received 'system_message_confirmed':",
    payload,
  );

  const { chat_id, message_id, messages_v } = payload;

  if (!chat_id || !message_id) {
    console.warn(
      "[ChatSyncService:AppSettings] Invalid system_message_confirmed payload:",
      payload,
    );
    return;
  }

  try {
    // Update message status to synced (if it's still 'sending').
    // IMPORTANT: Use updateMessageStatus() NOT getMessage()→spread→saveMessage().
    // See the comment in handleAppSettingsSkillWaitingForUserImpl for the full
    // explanation of why saveMessage() on an existing message can silently corrupt
    // the message via a key re-generation race.
    const message = await chatDB.getMessage(message_id);
    if (message && message.status === "sending") {
      await chatDB.updateMessageStatus(message_id, "synced");
      console.debug(
        `[ChatSyncService:AppSettings] Updated system message ${message_id} status to 'synced'`,
      );
    }

    // Update the chat's messages_v version counter
    if (messages_v !== undefined) {
      await chatDB.updateChatComponentVersion(
        chat_id,
        "messages_v",
        messages_v,
      );
      console.debug(
        `[ChatSyncService:AppSettings] Updated chat ${chat_id} messages_v to ${messages_v}`,
      );
    }
  } catch (error) {
    console.error(
      "[ChatSyncService:AppSettings] Error handling system_message_confirmed:",
      error,
    );
  }
}

/**
 * Payload structure for pending_ai_response WebSocket message.
 *
 * Sent by the backend pending delivery system when the user reconnects
 * after an AI response completed while they were offline. Contains
 * PLAINTEXT content that the client must encrypt with the chat key
 * before persisting (zero-knowledge architecture).
 */
interface PendingAIResponsePayload {
  type: "ai_response";
  chat_id: string;
  message_id: string; // AI task ID / message ID (for deduplication)
  content: string; // PLAINTEXT AI response content (full_content_so_far)
  user_id: string; // User's UUID
  fired_at: number; // Unix timestamp when the AI response was generated
  model_name?: string; // AI model name used for the response (for encryption and display)
  category?: string; // Mate category of the response (for encryption and display)
}

interface WorkflowChatDeliverySummary {
  delivery_id: string;
  chat_id: string;
  message_id: string;
  status: string;
  encrypted_payload: string;
  created_at: number;
  expires_at: number;
  claim_generation: number;
  claim_expires_at?: number;
}

interface WorkflowChatDeliveriesAvailablePayload {
  deliveries?: WorkflowChatDeliverySummary[];
}

interface WorkflowChatDeliveryClaimedPayload extends WorkflowChatDeliverySummary {
  workflow_id?: string;
  run_id?: string;
  client_persisted?: boolean;
  existing_chat?: {encrypted_chat_key:string;encrypted_title?:string;encrypted_category?:string;messages_v?:number;title_v?:number;created_at?:number} | null;
  embeds?: Array<{embed_id:string;content_type:string;content:Record<string,unknown>}>;
  title: string;
  message: string;
  claim_token: string;
  claim_generation: number;
  claim_issued_at: number;
  claim_expires_at: number;
  request_id?: string | null;
}

interface WorkflowChatDeliveryPersistedPayload {
  delivery_id: string;
  request_id?: string | null;
}

const WORKFLOW_DELIVERY_PERSIST_TIMEOUT_MS = 15_000;
export function notifyCommittedWorkflowDelivery(
  payload: Pick<WorkflowChatDeliveryClaimedPayload, "delivery_id" | "chat_id" | "message_id" | "title" | "message">,
  expectedIdentity = getWorkspaceCacheIdentity(),
): void {
  if (!expectedIdentity || expectedIdentity !== getWorkspaceCacheIdentity()) return;
  if (!claimChatMessageNotification(get(userProfile).user_id || "", payload.chat_id, payload.message_id) ||
      isChatVisiblyActive(payload.chat_id)) return;
  // Synchronous, so the TypeScript twin of the body formatter is used here.
  const preview = notificationBodyText(payload.message.replace(/\[View workflow run\]\([^)]*\)/g, ""))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
  notificationStore.chatMessage(payload.chat_id, payload.title, preview || "New workflow message", undefined, "openmates_official");
}

export function handleWorkflowChatDeliveryAcknowledgedImpl(_payload: WorkflowChatDeliverySummary): void {
  // ACK is a persistence receipt, including on reconnect. It is never another
  // new-message event; the claimant or ordinary canonical broadcast owns notices.
}
const pendingWorkflowDeliveryPersists = new Map<
  string,
  {
    resolve: () => void;
    reject: (error: Error) => void;
    timeoutId: ReturnType<typeof setTimeout>;
  }
>();

export async function handleWorkflowChatDeliveriesAvailableImpl(
  payload: WorkflowChatDeliveriesAvailablePayload,
): Promise<void> {
  const deliveries = Array.isArray(payload.deliveries) ? payload.deliveries : [];
  if (deliveries.length === 0) return;
  const { webSocketService } = await import("./websocketService");
  for (const delivery of deliveries) {
    if (!delivery.delivery_id || !["delivery_pending", "claimed"].includes(delivery.status)) continue;
    if (delivery.status === "claimed" && (delivery.claim_expires_at || 0) * 1000 > Date.now()) {
      setTimeout(() => { void webSocketService.sendMessage("workflow_chat_delivery_claim", {
        delivery_id: delivery.delivery_id, request_id: `workflow-delivery-${delivery.delivery_id}`,
      }); }, (delivery.claim_expires_at || 0) * 1000 - Date.now() + 1000);
      continue;
    }
    await webSocketService.sendMessage("workflow_chat_delivery_claim", {
      delivery_id: delivery.delivery_id,
      request_id: `workflow-delivery-${delivery.delivery_id}`,
    });
  }
}

export async function handleWorkflowChatDeliveryClaimedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: WorkflowChatDeliveryClaimedPayload,
): Promise<void> {
  if (payload.workflow_id) {
    await handleRunLinkedWorkflowDelivery(serviceInstance, payload);
    return;
  }
  const { delivery_id, chat_id, message_id, title, message } = payload;
  if (!delivery_id || !chat_id || !message_id || !title || !message) {
    console.warn("[ChatSyncService:WorkflowDelivery] Invalid claimed payload", payload);
    return;
  }

  const existingMessage = await chatDB.getMessage(message_id);
  if (existingMessage) {
    console.debug(
      `[ChatSyncService:WorkflowDelivery] Message ${message_id} already exists locally, acknowledging duplicate delivery`,
    );
    await sendWorkflowChatDeliveryAck(payload);
    return;
  }

  const createdAt = payload.created_at || Math.floor(Date.now() / 1000);
  const category = "openmates_official";
  try {
    const existingChat = await chatDB.getChat(chat_id);
    const workflowExistingChat = existingChat !== null;
    const { chatKey, encryptedChatKey } = await chatKeyManager.createAndPersistKeyLocked(chat_id);
    const encryptedTitle = workflowExistingChat && existingChat!.encrypted_title ? existingChat!.encrypted_title : await encryptWithChatKey(title, chatKey);
    const encryptedCategory = workflowExistingChat && existingChat!.encrypted_category ? existingChat!.encrypted_category : await encryptWithChatKey(category, chatKey);
    const encryptedContent = await encryptWithChatKey(message, chatKey);
    if (!encryptedTitle || !encryptedCategory || !encryptedContent || !encryptedChatKey) {
      throw new Error("Workflow delivery encryption returned empty ciphertext");
    }
    const messagesVersion = workflowExistingChat
      ? Math.max(Number(existingChat!.messages_v || 0) + 1, 1)
      : 1;

    const chat = workflowExistingChat
      ? {
          ...existingChat!,
          updated_at: createdAt,
          messages_v: messagesVersion,
          last_edited_overall_timestamp: createdAt,
          unread_count: Number(existingChat!.unread_count || 0) + 1,
        }
      : {
          chat_id,
          encrypted_title: encryptedTitle,
          encrypted_category: encryptedCategory,
          encrypted_chat_key: encryptedChatKey,
          created_at: createdAt,
          updated_at: createdAt,
          messages_v: messagesVersion,
          title_v: 1,
          last_edited_overall_timestamp: createdAt,
          unread_count: 1,
          category,
        };
    await chatDB.updateChat(chat as import("../types/chat").Chat);

    const workflowMessage = {
      message_id,
      chat_id,
      role: "assistant" as const,
      content: message,
      created_at: createdAt,
      status: "synced" as const,
      encrypted_content: encryptedContent,
      category,
      encrypted_category: encryptedCategory,
    };
    await chatDB.saveMessage(workflowMessage);

    const { sendSyncInspirationChatImpl } = await import("./sendersSync");
    await sendSyncInspirationChatImpl(
      serviceInstance,
      chat_id,
      message_id,
      message,
      category,
      encryptedTitle,
      encryptedCategory,
      encryptedContent,
      encryptedChatKey,
      createdAt,
      undefined,
      undefined,
      workflowExistingChat,
    );

    await sendWorkflowChatDeliveryPersist(payload, {
      encrypted_title: encryptedTitle,
      encrypted_category: encryptedCategory,
      encrypted_chat_key: encryptedChatKey,
      created_at: createdAt,
      messages_v: messagesVersion,
      title_v: workflowExistingChat ? existingChat!.title_v : 1,
    }, {
      role: "assistant",
      encrypted_content: encryptedContent,
      created_at: createdAt,
    });
    await sendWorkflowChatDeliveryAck(payload);

    serviceInstance.dispatchEvent(
      new CustomEvent("chatUpdated", {
        detail: {
          chat_id,
          chat,
          newMessage: workflowMessage,
          type: "workflow_chat_delivery",
          messagesUpdated: true,
        },
      }),
    );
  } catch (error) {
    console.error("[ChatSyncService:WorkflowDelivery] Failed to process claimed delivery", error);
  }
}

async function handleRunLinkedWorkflowDelivery(
  serviceInstance: ChatSynchronizationService,
  payload: WorkflowChatDeliveryClaimedPayload,
): Promise<void> {
  const { chat_id, message_id, title, message } = payload;
  const notificationIdentity = getWorkspaceCacheIdentity();
  if (payload.client_persisted) {
    // The server already committed the winning client ciphertext atomically.
    // Reconnect recovery acknowledges the winning ciphertext and explicitly
    // requests bounded normal sync: the claimant is excluded from broadcasts,
    // and a crash may have happened before this device saved its local row.
    const identity = getWorkspaceCacheIdentity();
    await sendWorkflowChatDeliveryAck(payload);
    if (!identity || identity !== getWorkspaceCacheIdentity()) return;
    try {
      await serviceInstance.hydrateSidebarChats([chat_id]);
      if (identity !== getWorkspaceCacheIdentity()) return;
      await serviceInstance.requestChatContentBatch_FOR_HANDLERS_ONLY([chat_id]);
    } catch (error) {
      console.warn("[WorkflowDelivery] Committed delivery awaits normal sync", error);
    }
    return;
  }
  try {
    let existingChat = await chatDB.getChat(chat_id);
    if (payload.existing_chat) {
      const canonical = payload.existing_chat;
      const { decryptChatKeyWithMasterKey } = await import("./encryption/MetadataEncryptor");
      const canonicalKey = canonical.encrypted_chat_key ? await decryptChatKeyWithMasterKey(canonical.encrypted_chat_key) : null;
      const activeKey = canonical.encrypted_chat_key ? await chatKeyManager.receiveKeyFromServer(chat_id, canonical.encrypted_chat_key) : null;
      if (!canonicalKey || !activeKey || canonicalKey.length !== activeKey.length || canonicalKey.some((byte,index)=>byte !== activeKey[index])) {
        throw new Error("Existing workflow chat key requires sync recovery");
      }
      existingChat = {...existingChat, ...canonical, chat_id} as import("../types/chat").Chat;
      await chatDB.updateChat(existingChat);
    }
    const createdAt = payload.created_at || Math.floor(Date.now() / 1000);
    if (!existingChat) {
      // ChatKeyManager's persister updates an existing local row. Establish only
      // routing/version metadata first so its wrapped key is durable before the
      // unchanged write guard validates it and any content is encrypted.
      existingChat = {
        chat_id, created_at: createdAt, updated_at: createdAt,
        messages_v: 0, title_v: 0, last_edited_overall_timestamp: createdAt,
        unread_count: 0,
      } as import("../types/chat").Chat;
      await chatDB.updateChat(existingChat);
    }
    const { chatKey, encryptedChatKey } = await chatKeyManager.createAndPersistKeyLocked(chat_id);
    if (!(await ensureChatKeySafeForWrite(chat_id, chatKey, "workflow delivery"))) {
      throw new Error("Workflow chat key is not ready for encryption");
    }
    const encryptedTitle = existingChat?.encrypted_title || await encryptWithChatKey(title, chatKey);
    const encryptedCategory = existingChat?.encrypted_category || await encryptWithChatKey("openmates_official", chatKey);
    const encryptedContent = await encryptWithChatKey(message, chatKey);
    if (!encryptedTitle || !encryptedCategory || !encryptedContent || !encryptedChatKey) throw new Error("Workflow encryption unavailable");
    const { deriveEmbedKeyFromChatKey, encryptWithEmbedKey, wrapEmbedKeyWithMasterKey, wrapEmbedKeyWithChatKey } = await import("./encryption/MetadataEncryptor");
    const { computeSHA256 } = await import("../message_parsing/utils");
    const { encode } = await import("@toon-format/toon");
    const { embedStore } = await import("./embedStore");
    const ownerId = get(userProfile).user_id;
    if (!ownerId) throw new Error("Workflow owner session unavailable");
    const hashedOwner = await computeSHA256(ownerId);
    const hashedChat = await computeSHA256(chat_id);
    const encryptedEmbeds = [];
    const localEmbeds = [];
    for (const embed of payload.embeds || []) {
      const key = await deriveEmbedKeyFromChatKey(chatKey, embed.embed_id);
      const content = encode({ ...embed.content, type: embed.content_type });
      const encrypted_content = await encryptWithEmbedKey(content, key);
      const encrypted_type = await encryptWithEmbedKey(embed.content_type, key);
      const preview = String(embed.content.title || embed.content.name || "Workflow result");
      const encrypted_text_preview = await encryptWithEmbedKey(preview, key);
      const master = await wrapEmbedKeyWithMasterKey(key);
      const chat = await wrapEmbedKeyWithChatKey(key, chatKey);
      if (!master || !chat) throw new Error("Workflow embed key wrapping unavailable");
      const hashedEmbed = await computeSHA256(embed.embed_id);
      const keys = [
        { key_type: "master" as const, encrypted_embed_key: master, hashed_chat_id: null },
        { key_type: "chat" as const, encrypted_embed_key: chat, hashed_chat_id: hashedChat },
      ];
      encryptedEmbeds.push({embed_id:embed.embed_id,encrypted_content,encrypted_type,encrypted_text_preview,
        embed_keys:keys.map(({key_type,encrypted_embed_key})=>({key_type,encrypted_embed_key}))});
      localEmbeds.push({embed,content,encrypted_content,encrypted_type,encrypted_text_preview,
        keys:keys.map(k=>({...k,hashed_embed_id:hashedEmbed,hashed_user_id:hashedOwner,created_at:createdAt}))});
    }
    const messagesVersion = Number(existingChat?.messages_v || 0) + 1;
    // One fenced server transaction stores only normal client ciphertext for the
    // chat, message and selected embeds. Never send a normal chat key or plaintext.
    await sendWorkflowChatDeliveryPersist(payload, {
      encrypted_title: encryptedTitle, encrypted_category: encryptedCategory,
      encrypted_chat_key: encryptedChatKey, created_at: createdAt,
      messages_v: messagesVersion, title_v: existingChat?.title_v || 1,
    }, {role:"assistant",encrypted_content:encryptedContent,created_at:createdAt,embeds:encryptedEmbeds});
    const chat = { ...existingChat, chat_id, encrypted_title:encryptedTitle,
      encrypted_category:encryptedCategory, encrypted_chat_key:encryptedChatKey,
      created_at:existingChat?.created_at || createdAt,updated_at:createdAt,messages_v:messagesVersion,
      title_v:existingChat?.title_v || 1,last_edited_overall_timestamp:createdAt,
      unread_count:Number(existingChat?.unread_count || 0)+1,category:"openmates_official" };
    await chatDB.updateChat(chat as import("../types/chat").Chat);
    for (const item of localEmbeds) {
      await embedStore.storeEmbedKeys(item.keys);
      await embedStore.putEncrypted(`embed:${item.embed.embed_id}`, {
        embed_id:item.embed.embed_id,encrypted_content:item.encrypted_content,
        encrypted_type:item.encrypted_type,encrypted_text_preview:item.encrypted_text_preview,
        hashed_chat_id:hashedChat,hashed_user_id:hashedOwner,status:"finished",encryption_mode:"client",
      }, item.embed.content_type as import("../message_parsing/types").EmbedType, item.content);
    }
    const workflowMessage = {message_id,chat_id,role:"assistant" as const,content:message,
      created_at:createdAt,status:"synced" as const,encrypted_content:encryptedContent,
      category:"openmates_official",encrypted_category:encryptedCategory};
    await chatDB.saveMessage(workflowMessage);
    notifyCommittedWorkflowDelivery(payload, notificationIdentity);
    await sendWorkflowChatDeliveryAck(payload);
    serviceInstance.dispatchEvent(new CustomEvent("chatUpdated", {detail:{chat_id,chat,
      newMessage:workflowMessage,type:"workflow_chat_delivery",messagesUpdated:true}}));
  } catch (error) {
    console.error("[WorkflowDelivery] Encrypted delivery could not complete", error);
  }
}

export function handleWorkflowChatDeliveryPersistedImpl(payload: WorkflowChatDeliveryPersistedPayload): void {
  const deliveryId = payload.delivery_id;
  if (!deliveryId) return;
  const pending = pendingWorkflowDeliveryPersists.get(deliveryId);
  if (!pending) return;
  clearTimeout(pending.timeoutId);
  pendingWorkflowDeliveryPersists.delete(deliveryId);
  pending.resolve();
}

async function sendWorkflowChatDeliveryPersist(
  claim: WorkflowChatDeliveryClaimedPayload,
  encryptedChatMetadata: Record<string, unknown>,
  encryptedMessage: Record<string, unknown>,
): Promise<void> {
  const { webSocketService } = await import("./websocketService");
  const persisted = waitForWorkflowChatDeliveryPersisted(claim.delivery_id);
  try {
    await webSocketService.sendMessage("workflow_chat_delivery_persist", {
      delivery_id: claim.delivery_id,
      claim_token: claim.claim_token,
      claim_generation: claim.claim_generation,
      claim_issued_at: claim.claim_issued_at,
      claim_expires_at: claim.claim_expires_at,
      encrypted_chat_metadata: JSON.stringify(encryptedChatMetadata),
      encrypted_message: JSON.stringify(encryptedMessage),
      request_id: `workflow-delivery-persist-${claim.delivery_id}`,
    });
  } catch (error) {
    clearWorkflowChatDeliveryPersistWaiter(claim.delivery_id);
    throw error;
  }
  await persisted;
}

function clearWorkflowChatDeliveryPersistWaiter(deliveryId: string): void {
  const pending = pendingWorkflowDeliveryPersists.get(deliveryId);
  if (!pending) return;
  clearTimeout(pending.timeoutId);
  pendingWorkflowDeliveryPersists.delete(deliveryId);
}

function waitForWorkflowChatDeliveryPersisted(deliveryId: string): Promise<void> {
  const existing = pendingWorkflowDeliveryPersists.get(deliveryId);
  if (existing) {
    clearTimeout(existing.timeoutId);
    pendingWorkflowDeliveryPersists.delete(deliveryId);
    existing.reject(new Error(`Superseded Workflow delivery persist waiter for ${deliveryId}`));
  }
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      pendingWorkflowDeliveryPersists.delete(deliveryId);
      reject(new Error(`Timed out waiting for Workflow delivery persistence: ${deliveryId}`));
    }, WORKFLOW_DELIVERY_PERSIST_TIMEOUT_MS);
    pendingWorkflowDeliveryPersists.set(deliveryId, { resolve, reject, timeoutId });
  });
}

async function sendWorkflowChatDeliveryAck(claim: WorkflowChatDeliveryClaimedPayload): Promise<void> {
  const { webSocketService } = await import("./websocketService");
  await webSocketService.sendMessage("workflow_chat_delivery_ack", {
    delivery_id: claim.delivery_id,
    claim_token: claim.claim_token,
    claim_generation: claim.claim_generation,
    claim_issued_at: claim.claim_issued_at,
    claim_expires_at: claim.claim_expires_at,
    request_id: `workflow-delivery-ack-${claim.delivery_id}`,
  });
}

/**
 * Handles the pending_ai_response WebSocket event when an AI response that completed
 * while the user was offline is delivered on reconnect.
 *
 * ARCHITECTURE (Zero-Knowledge Pending Delivery):
 * The backend queued the AI response plaintext in the pending delivery cache (60-day TTL).
 * On reconnect, the WebSocket endpoint sends it as a pending_ai_response event.
 * This handler is responsible for:
 * 1. Deduplicating by message_id (response may already have arrived via normal flow)
 * 2. Looking up the chat and chat key
 * 3. Creating an assistant message in IndexedDB
 * 4. Encrypting and sending back to server via sendCompletedAIResponse
 * 5. Dispatching UI events so the chat shows the response
 */
export async function handlePendingAIResponseImpl(
  serviceInstance: ChatSynchronizationService,
  payload: PendingAIResponsePayload,
): Promise<void> {
  console.info("[ChatSyncService:PendingAI] Received 'pending_ai_response':", {
    chat_id: payload.chat_id,
    message_id: payload.message_id,
    content_length: payload.content?.length || 0,
    fired_at: payload.fired_at,
  });

  const { chat_id, message_id, content } = payload;

  if (!chat_id || !message_id || !content) {
    console.warn(
      "[ChatSyncService:PendingAI] Invalid pending_ai_response payload:",
      payload,
    );
    return;
  }

  try {
    // Deduplicate only if the local row already contains the completed response.
    // A tab can close mid-stream, leaving a partial assistant row behind; the
    // reconnect-delivered pending response is the authoritative completed copy.
    const existingMessage = await chatDB.getMessage(message_id);
    let shouldReplaceExistingAIResponse = false;
    if (existingMessage) {
      const existingContent =
        typeof existingMessage.content === "string" ? existingMessage.content : "";
      const isAlreadyCompleted =
        (existingMessage.status === "synced" ||
          existingMessage.status === "delivered") &&
        existingContent === content;
      if (existingMessage.status === "waiting_for_user") {
        console.debug(
          `[ChatSyncService:PendingAI] Message ${message_id} is waiting_for_user locally, skipping pending response`,
        );
        return;
      }
      const isKnownInterruptedState =
        existingMessage.status === "streaming" ||
        existingMessage.status === "processing";
      const isPartialCompletedRow =
        (existingMessage.status === "synced" ||
          existingMessage.status === "delivered") &&
        content.length > existingContent.length &&
        content.startsWith(existingContent);
      if (
        !isAlreadyCompleted &&
        existingMessage.role === "assistant" &&
        (isKnownInterruptedState || isPartialCompletedRow)
      ) {
        shouldReplaceExistingAIResponse = true;
        console.info(
          `[ChatSyncService:PendingAI] Replacing stale local AI response ${message_id} ` +
            `(${existingMessage.status}, ${existingContent.length} chars) with completed pending response (${content.length} chars)`,
        );
      } else {
        console.debug(
          `[ChatSyncService:PendingAI] Message ${message_id} already exists locally, skipping duplicate`,
        );
        return;
      }
    }

    // Look up the chat - it must exist locally for us to encrypt with its key
    const chat = await chatDB.getChat(chat_id);
    if (!chat) {
      console.warn(
        `[ChatSyncService:PendingAI] Chat ${chat_id} not found locally for pending AI response. ` +
          `Message will be picked up on next full sync.`,
      );
      return;
    }

    // Get the chat key for encryption
    const chatKey = await chatKeyManager.getKey(chat_id);
    if (!chatKey) {
      console.error(
        `[ChatSyncService:PendingAI] No chat key available for chat ${chat_id}, cannot encrypt pending AI response`,
      );
      return;
    }

    // Skip error responses - they shouldn't be persisted
    if (content.includes("[ERROR") || content === "chat.an_error_occured") {
      console.debug(
        `[ChatSyncService:PendingAI] Skipping error response for message ${message_id}`,
      );
      return;
    }

    // Create the assistant message
    // Store as markdown string (same as handleAIBackgroundResponseCompletedImpl)
    // Include model_name and category so they get encrypted by chatDB.saveMessage
    // and sent back to server via sendCompletedAIResponse for proper display
    const now = Math.floor(Date.now() / 1000);
    const aiMessage = {
      message_id: message_id,
      chat_id: chat_id,
      role: "assistant" as const,
      content: content, // Store as markdown string
      status: "synced" as const,
      created_at: payload.fired_at || now,
      encrypted_content: "", // Will be set by encryption in chatDB.saveMessage
      // Include model_name and category if available from the pending delivery payload.
      // These are needed for proper mate icon display and model badge rendering.
      // When encrypted by chatDB.saveMessage, they become encrypted_model_name and encrypted_category.
      model_name: payload.model_name || undefined,
      category: payload.category || undefined,
    };

    // Save to IndexedDB (chatDB handles encryption with chat key)
    if (shouldReplaceExistingAIResponse) {
      const replaced = await chatDB.replaceMessageById(aiMessage, {
        allowedExistingStatuses: ["streaming", "processing", "synced", "delivered"],
        expectedExistingRole: "assistant",
      });
      if (!replaced) {
        return;
      }
    } else {
      await chatDB.saveMessage(aiMessage);
    }
    console.info(
      `[ChatSyncService:PendingAI] Saved pending AI response ${message_id} to IndexedDB for chat ${chat_id}`,
    );

    // Update chat metadata with new messages_v.
    // Use the server-provided fired_at timestamp (when the AI actually finished), not
    // Date.now() (reconnect time), so that the chat sorts to its correct position in
    // history rather than always jumping to the top when the user reconnects.
    const newMessagesV = (chat.messages_v || 0) + 1;
    const newLastEdited = payload.fired_at || aiMessage.created_at;
    const updatedChat = {
      ...chat,
      messages_v: newMessagesV,
      last_edited_overall_timestamp: newLastEdited,
    };
    await chatDB.updateChat(updatedChat as import("../types/chat").Chat);
    console.info(
      `[ChatSyncService:PendingAI] Updated chat ${chat_id} metadata: messages_v=${newMessagesV}, last_edited=${newLastEdited} (fired_at=${payload.fired_at})`,
    );

    // Dispatch chatUpdated event to trigger UI refresh
    serviceInstance.dispatchEvent(
      new CustomEvent("chatUpdated", {
        detail: {
          chat_id: chat_id,
          chat: updatedChat,
          newMessage: aiMessage,
          type: "pending_ai_response",
          messagesUpdated: true,
        },
      }),
    );

    // Send encrypted AI response back to server for Directus storage (zero-knowledge)
    try {
      console.debug(
        "[ChatSyncService:PendingAI] Sending encrypted pending AI response to server:",
        {
          messageId: aiMessage.message_id,
          chatId: aiMessage.chat_id,
          contentLength: aiMessage.content?.length || 0,
        },
      );
      await serviceInstance.sendCompletedAIResponse(
        aiMessage as import("../types/chat").Message,
      );
      console.info(
        `[ChatSyncService:PendingAI] Sent encrypted AI response ${message_id} to server for Directus storage`,
      );
    } catch (sendError) {
      console.error(
        "[ChatSyncService:PendingAI] Error sending encrypted AI response to server:",
        sendError,
      );
      // Message is saved locally, will be synced on next sendCompletedAIResponse attempt
    }
  } catch (error) {
    console.error(
      "[ChatSyncService:PendingAI] Error handling pending_ai_response:",
      error,
    );
  }
}

/**
 * Payload structure for reminder_fired WebSocket message.
 *
 * Sent by the backend Celery task when a scheduled reminder becomes due.
 * Contains PLAINTEXT content that the client must encrypt with the chat key
 * before persisting (zero-knowledge architecture).
 */
interface ReminderFiredPayload {
  reminder_id: string;
  chat_id?: string;
  message_id: string;
  target_type: "new_chat" | "existing_chat" | "embed";
  is_repeating: boolean;
  content: string; // PLAINTEXT reminder content
  chat_title?: string; // For new_chat target
  target_embed_id?: string;
  target_embed_app_id?: string;
  target_embed_title?: string;
  user_id: string; // User's UUID (used for WebSocket routing)
  fired_at?: number; // Unix timestamp when the reminder actually fired (set by backend)
  response_type?: "simple" | "full"; // "simple" = notification-only, "full" = AI executes task
}

/**
 * Handles the reminder_fired WebSocket event when a scheduled reminder fires.
 *
 * ARCHITECTURE (Zero-Knowledge Reminder Delivery):
 * The backend Celery task sends the PLAINTEXT reminder content via WebSocket.
 * This handler is responsible for:
 * 1. Encrypting the content with the chat key (zero-knowledge)
 * 2. Creating a system message in IndexedDB
 * 3. Sending the encrypted message back to the server via chat_system_message_added
 * 4. Dispatching events so the UI shows the system message
 * 5. Dispatching a reminderFiredInChat event to trigger an AI follow-up response
 *
 * This ensures the server never stores messages encrypted with the wrong key
 * (vault key vs chat key mismatch that causes "Content decryption failed").
 */
export async function handleReminderFiredImpl(
  serviceInstance: ChatSynchronizationService,
  payload: ReminderFiredPayload,
): Promise<void> {
  console.info("[ChatSyncService:Reminder] Received 'reminder_fired':", {
    reminder_id: payload.reminder_id,
    chat_id: payload.chat_id,
    target_type: payload.target_type,
    is_repeating: payload.is_repeating,
  });

  const { chat_id, message_id, content, target_type, chat_title } = payload;

  if (!message_id || !content || (target_type !== "embed" && !chat_id)) {
    console.warn(
      "[ChatSyncService:Reminder] Invalid reminder_fired payload:",
      payload,
    );
    return;
  }

  try {
    if (target_type === "embed") {
      const embedId = payload.target_embed_id;
      const title = payload.target_embed_title || chat_title || "Saved item reminder";
      if (!embedId) {
        console.warn("[ChatSyncService:Reminder] Embed reminder missing target_embed_id", payload);
        return;
      }

      notificationStore.addNotificationWithOptions("info", {
        title: "Reminder",
        message: title,
        messageSecondary: content.replace(/\*\*Reminder\*\*\n\n|\n\n---[\s\S]*$/g, "").trim() || "Your saved item reminder is due.",
        duration: 0,
        dismissible: true,
        actionLabel: "Open saved item",
        dedupeKey: `reminder-embed-${payload.reminder_id}`,
        onAction: async () => {
          const { resolveEmbed, decodeToonContent } = await import("./embedResolver");
          const { embedStore } = await import("./embedStore");
          const embedData = await resolveEmbed(embedId);
          if (!embedData) return;
          const decodedContent = await decodeToonContent(embedData.content);
          const embedEntry = await embedStore.get(`embed:${embedId}`);
          const embedRecord = typeof embedEntry === "object" && embedEntry !== null ? embedEntry : null;
          const rawType = String(embedRecord?.type || embedRecord?.embed_type || "app-skill-use");
          const autoConvertedTypes = ["code", "code-code", "sheet", "sheets-sheet", "math-plot", "document", "docs-doc"];
          dispatchEmbedFullscreen({
            embedId,
            embedData,
            decodedContent,
            embedType: autoConvertedTypes.includes(rawType) ? rawType : "app-skill-use",
            attrs: {
              type: rawType,
              contentRef: `embed:${embedId}`,
              status: embedData.status || "finished",
            },
          });
        },
      });
      return;
    }

    if (!chat_id) return;

    // Deduplicate: if this message already exists locally (e.g., the user received it
    // via real-time WebSocket AND again via pending delivery on reconnect), skip it.
    const existingMessage = await chatDB.getMessage(message_id);
    if (existingMessage) {
      console.debug(
        `[ChatSyncService:Reminder] Message ${message_id} already exists locally, skipping duplicate`,
      );
      return;
    }
    // Use fired_at from the backend payload for correct message ordering.
    // When the user was offline, the reminder fires server-side (fired_at) but the
    // pending delivery is only received when the user reconnects. Using Date.now()
    // would give the system message a timestamp AFTER the AI response it triggered.
    const firedAt = payload.fired_at || Math.floor(Date.now() / 1000);

      const { webSocketService } = await import("./websocketService");

    // For existing_chat: chat must exist locally with a chat key
    // For new_chat: we need to create the chat locally first
    let chatKey: Uint8Array | null = null;

    if (target_type === "existing_chat") {
      // Chat should already exist locally
      const chat = await chatDB.getChat(chat_id);
      if (!chat) {
        console.warn(
          `[ChatSyncService:Reminder] Chat ${chat_id} not found locally for existing_chat reminder. ` +
            `Message will be picked up on next sync.`,
        );
        return;
      }
      chatKey = await chatKeyManager.getKey(chat_id);
      if (
        chatKey &&
        !(await ensureChatKeySafeForWrite(
          chat_id,
          chatKey,
          "reminder existing-chat system message encryption",
        ))
      ) {
        return;
      }
    } else {
      // new_chat: Create the chat locally first
      // Generate a new chat key for this chat
      // Create key through ChatKeyManager (single source of truth for key creation)
      const { chatKeyManager } = await import("./encryption/ChatKeyManager");
      chatKey = chatKeyManager.createKeyForNewChat(chat_id);

      if (!chatKey) {
        console.error(
          "[ChatSyncService:Reminder] Failed to generate chat key for new reminder chat",
        );
        return;
      }

      const now = firedAt;

      // Encrypt the title with the new chat key
      const titleText = chat_title || "Reminder";
      const encryptedTitle = await encryptWithChatKey(titleText, chatKey);

      const newChat = {
        chat_id: chat_id,
        title: titleText, // Plaintext for local display
        encrypted_title: encryptedTitle,
        created_at: now,
        updated_at: now,
        messages_v: 0,
        title_v: 0,
        last_edited_overall_timestamp: now,
        unread_count: 1,
      };

      await chatDB.updateChat(newChat as import("../types/chat").Chat);
      console.info(
        `[ChatSyncService:Reminder] Created new local chat ${chat_id} for reminder`,
      );
    }

    if (!chatKey) {
      console.error(
        `[ChatSyncService:Reminder] No chat key available for chat ${chat_id}, cannot encrypt reminder`,
      );
      return;
    }

    // Encrypt the reminder content with the chat key (zero-knowledge)
    const encryptedContent = await encryptWithChatKey(content, chatKey);
    if (!encryptedContent) {
      console.error(
        "[ChatSyncService:Reminder] Failed to encrypt reminder content",
      );
      return;
    }

    // Create the system message
    const now = firedAt;
    const systemMessage = {
      message_id: message_id,
      chat_id: chat_id,
      role: "system" as const,
      content: content, // Plaintext for local display
      created_at: now,
      status: "sending" as const,
      encrypted_content: encryptedContent,
    };

    // Save to IndexedDB
    await chatDB.saveMessage(systemMessage);
    console.debug(
      `[ChatSyncService:Reminder] Saved reminder system message ${message_id} to IndexedDB`,
    );

    // For existing_chat reminders: update the chat's last_edited_overall_timestamp so the chat
    // moves to the top of the sidebar list when the reminder fires.
    // (For new_chat reminders this is already handled when the chat is created above.)
    // A reminder firing is a meaningful event the user should see, so it should sort the chat up
    // just like any other system/user/assistant message.
    let updatedChatForDispatch: import("../types/chat").Chat | null = null;
    if (target_type === "existing_chat") {
      try {
        const existingChat = await chatDB.getChat(chat_id);
        if (existingChat) {
          const updatedChat: import("../types/chat").Chat = {
            ...existingChat,
            last_edited_overall_timestamp: now,
            updated_at: now,
          };
          await chatDB.updateChat(updatedChat);
          updatedChatForDispatch = updatedChat;
          console.debug(
            `[ChatSyncService:Reminder] Updated chat ${chat_id} last_edited_overall_timestamp for reminder system message`,
          );
        }
      } catch (chatUpdateError) {
        console.warn(
          `[ChatSyncService:Reminder] Failed to update chat timestamp for reminder:`,
          chatUpdateError,
        );
      }
    }

    // Send encrypted content to server for persistence via existing system message flow
    const serverPayload = {
      chat_id: chat_id,
      message: {
        message_id: message_id,
        role: "system",
        encrypted_content: encryptedContent,
        created_at: now,
      },
    };

    try {
      await webSocketService.sendMessage(
        "chat_system_message_added",
        serverPayload,
      );

      // Update status to synced
      const syncedMessage = { ...systemMessage, status: "synced" as const };
      await chatDB.saveMessage(syncedMessage);
      console.debug(
        `[ChatSyncService:Reminder] Sent reminder system message ${message_id} to server for persistence`,
      );
    } catch (sendError) {
      console.error(
        "[ChatSyncService:Reminder] Error sending reminder message to server:",
        sendError,
      );
      // Message is saved locally, will be synced later
    }

    // Dispatch chatUpdated event to trigger UI refresh
    // This makes the system message appear in the chat immediately
    // Include chat object so Chats.svelte uses the in-place patch path (faster than full DB reload)
    serviceInstance.dispatchEvent(
      new CustomEvent("chatUpdated", {
        detail: {
          chat_id: chat_id,
          type: "reminder_system_message_added",
          newMessage: systemMessage,
          messagesUpdated: true,
          ...(updatedChatForDispatch ? { chat: updatedChatForDispatch } : {}),
        },
      }),
    );

    // Dispatch reminderFiredInChat event so ActiveChat can trigger an AI follow-up.
    // Only relevant for response_type="full" — simple reminders are notification-only
    // and should NOT trigger any AI request (which would fail credit checks).
    const response_type = payload.response_type || "simple";
    serviceInstance.dispatchEvent(
      new CustomEvent("reminderFiredInChat", {
        detail: {
          chat_id: chat_id,
          message_id: message_id,
          content: content,
          target_type: target_type,
          response_type: response_type,
        },
      }),
    );

    // Show in-app notification for the reminder.
    // For existing_chat: use the decrypted chat title and category so the user
    // can immediately identify which chat the reminder is about.
    // For new_chat: use the chat_title from the payload (the reminder prompt excerpt).
    let notificationTitle = chat_title || "Reminder";
    let notificationCategory: string | undefined;

    if (target_type === "existing_chat") {
      try {
        const { chatMetadataCache } = await import("./chatMetadataCache");
        const existingChat = await chatDB.getChat(chat_id);
        if (existingChat) {
          const meta = await chatMetadataCache.getDecryptedMetadata(existingChat);
          if (meta?.title) notificationTitle = meta.title;
          if (meta?.category) notificationCategory = meta.category;
        }
      } catch {
        // Best-effort — fall back to payload chat_title
      }
    }

    // Extract the prompt from the reminder message content (strip the markdown formatting)
    const promptMatch = content.match(/\*\*Reminder\*\*\n\n([\s\S]*?)\n\n---/);
    const notificationPreview = promptMatch
      ? (await notificationBodyFor(promptMatch[1])).substring(0, 100)
      : "Your reminder has triggered";
    if (!isChatVisiblyActive(chat_id)) {
      notificationStore.chatMessage(
        chat_id,
        notificationTitle,
        notificationPreview,
        undefined,
        notificationCategory,
      );
    }

    console.info(
      `[ChatSyncService:Reminder] Processed reminder for chat ${chat_id} (${target_type})`,
    );
  } catch (error) {
    console.error(
      "[ChatSyncService:Reminder] Error handling reminder_fired:",
      error,
    );
  }
}


// ---------------------------------------------------------------------------
// user_notification — server-initiated toast with optional deep-link button
// ---------------------------------------------------------------------------

/**
 * Payload emitted by the backend as a "user_notification" WebSocket event.
 * Currently produced by set_reminder_skill when the user has no active email
 * notifications, so they are warned in real-time at the moment the reminder is set.
 */
interface UserNotificationPayload {
  notification_type?: "info" | "success" | "warning" | "error";
  message: string;
  message_key?: string;
  message_values?: Record<string, string | number | boolean | null>;
  /** Optional label for an action button rendered inside the toast */
  action_label?: string;
  /** Settings deep-link path (e.g. "chat/notifications") to open when the button is tapped */
  action_deep_link?: string;
  /** Override auto-dismiss duration in ms (default: 12 000) */
  duration?: number;
  dedupe_key?: string;
}

/**
 * Handles the "user_notification" WebSocket event.
 *
 * Renders a toast notification via notificationStore and, when an
 * action_deep_link is provided, attaches a button that navigates the user
 * directly to the referenced settings page via settingsDeepLink.
 */
export async function handleUserNotificationImpl(
  payload: UserNotificationPayload,
): Promise<void> {
  try {
    const {
      notification_type = "warning",
      message,
      message_key,
      message_values,
      action_label,
      action_deep_link,
      duration = 12000,
      dedupe_key,
    } = payload;

    console.warn("[ChatSyncService:UserNotification] Received user_notification:", {
      notification_type,
      message,
      message_key,
      action_deep_link,
    });

    markDeviceReceivedFreeTestingCreditsFromNotification(message_key);

    const translatedMessage = message_key
      ? get(text)(message_key, message_values ?? {})
      : message;

    let onAction: (() => void) | undefined;

    if (action_label && action_deep_link) {
      // Lazy-import the settings deep-link store to avoid circular deps
      onAction = async () => {
        const { settingsDeepLink } = await import("../stores/settingsDeepLinkStore");
        const { panelState } = await import("../stores/panelStateStore");
        settingsDeepLink.set(action_deep_link);
        panelState.openSettings();
      };
    }

    notificationStore.addNotificationWithOptions(notification_type, {
      message: translatedMessage,
      duration,
      dedupeKey: dedupe_key,
      dismissible: true,
      ...(action_label && onAction
        ? { actionLabel: action_label, onAction }
        : {}),
    });
  } catch (error) {
    console.error(
      "[ChatSyncService:UserNotification] Error handling user_notification:",
      error,
    );
  }
}
