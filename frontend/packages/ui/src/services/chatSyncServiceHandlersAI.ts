import { messageAccepted, replyFinished } from "./eventSounds";
import { getWorkspaceCacheIdentity } from "./workspaceQueryCache";
import { isFirstSendStopped } from "./drafts/draftSendClaims";
import {
  RECOMMENDATIONS_IN_BUILD, decryptRecommendationsState, encryptRecommendationsState,
  reconcileIncomingRecommendations,
} from "./chatRecommendationsPersistence";
import { setChatRecommendations } from "../stores/chatRecommendationsStore";
import type { ChatRecommendation, ChatRecommendationsState } from "../types/recommendations";
import { persistGeneratedChatMetadata } from "./generatedChatMetadataPersistence";
import { getWorkspaceCacheEpoch, registerWorkspaceCacheClear } from "./workspaceCacheLifecycle";
import { noteChatMetadataTurn, completeChatMetadataTurn, isChatMetadataTurnCurrent } from "./lateChatMetadataGuard";
// frontend/packages/ui/src/services/chatSyncServiceHandlersAI.ts
import type { ChatSynchronizationService, IndependentReplyView } from "./chatSyncService";
import type { ChatCompressionCheckpoint, PreprocessorStepResult } from "../types/chat";
import { aiTypingStore } from "../stores/aiTypingStore";
import { chatDB } from "./db"; // Import chatDB
import { incognitoChatService } from "./incognitoChatService";
import { clearQueuedProcessing, clearQueuedProcessingForMessage, hasQueuedProcessing, recordQueuedProcessing } from "./queuedMessageLifecycle";
import { storeEmbed, markEmbedAsError } from "./embedResolver"; // Import storeEmbed and markEmbedAsError
import { chatMetadataCache } from "./chatMetadataCache"; // Import for cache invalidation after post-processing
import { chatListCache } from "./chatListCache"; // Import for cache invalidation when metadata arrives
import { flushPendingMessagesForChat } from "./chatSyncServiceHandlersChatUpdates"; // Flush messages queued while chat key was unavailable
import { flushPendingSystemMessagesForChat } from "./chatSyncServiceHandlersAppSettings"; // Flush system messages queued while chat key was unavailable
import { isChatVisiblyActive } from "./chatNotificationVisibility";
import { announceChatMessageOnce, isFinalizedChatMessage, noteChatMessageCard } from "./chatMessageNotificationReceipt";
import type { EmbedType } from "../message_parsing/types";
import { notificationStore } from "../stores/notificationStore";
import { unreadMessagesStore } from "../stores/unreadMessagesStore";
import { webSocketService } from "./websocketService"; // For notifying data activity during AI streaming
import { persistComposerGhostSuggestion, persistPostProcessingComposerFallback } from "./composerGhostSuggestion";
import { normalizeToUnixSeconds } from "./timestampUtils";
import { persistClientEncryptedEmbedDiffRows } from "./streamedEmbedRevisionHistory";
import { recordRecoveryFinalTimestamp } from "./recoveryAssistantTimestamp";
import { chatKeyManager } from "./encryption/ChatKeyManager";
import { ensureChatKeySafeForWrite } from "./chatKeyWriteGuard";
import {
  addPendingAIResponse,
  removePendingAIResponse,
} from "./pendingAIResponses";
import {
  encryptWithChatKey,
  decryptWithChatKey,
  encryptArrayWithChatKey,
  decryptArrayWithChatKey,
} from "./encryption/MessageEncryptor";
import {
  encryptChatKeyWithMasterKey,
  encryptWithMasterKey,
  generateEmbedKey,
  deriveEmbedKeyFromChatKey,
  encryptWithEmbedKey,
  wrapEmbedKeyWithMasterKey,
  wrapEmbedKeyWithChatKey,
} from "./encryption/MetadataEncryptor";

import { completePersonalChatMessage } from "./personalChatTurnBarrier";
import { refreshPersistedAssistantVersion } from "./chatRecoveryVersionRefresh";
import { chatAfterRecoveredReply } from "./chatRecoveryVersionApply";
/** Opt-in shared Rust core build: the decision runs in the shared Worker `sync` unit. */
const RUST_SYNC_BUILD: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === "1";
function rustRecoveryPolicy() {
  return import("./rustCore/sync/rustRecoveryPolicy");
}
import { getConnectedAccountMutationEpoch } from "./connectedAccountStorageService";

const storageFailureImmediateRetryIds = new Set<string>();

// Safe TOON decoder for metadata extraction (local to avoid circular deps)
let toonDecode:
  | ((toonString: string, options?: { strict?: boolean }) => unknown)
  | null = null;
async function decodeToonContentSafe(
  toonContent: string | null | undefined,
): Promise<unknown> {
  if (!toonContent) return null;
  if (typeof toonContent !== "string") {
    if (typeof toonContent === "object") return toonContent;
    return null;
  }
  if (!toonDecode) {
    try {
      const toonModule = await import("@toon-format/toon");
      toonDecode = toonModule.decode;
    } catch (error) {
      console.warn(
        "[ChatSyncService:AI] TOON decoder not available, using JSON fallback:",
        error,
      );
    }
  }
  if (toonDecode) {
    try {
      // Use non-strict mode to be lenient with content that may have edge-case formatting
      // (e.g., large pasted text with unusual indentation or special characters)
      return toonDecode(toonContent, { strict: false });
    } catch (err) {
      console.debug(
        "[ChatSyncService:AI] TOON decode failed, JSON fallback:",
        err instanceof Error ? err.message : String(err),
        {
          contentLength: toonContent.length,
          contentPreview: toonContent.substring(0, 200),
        },
      );
    }
  }
  try {
    return JSON.parse(toonContent);
  } catch {
    return null;
  }
}
import * as LucideIcons from "@lucide/svelte";

/**
 * Check if a string is a valid Lucide icon name
 */
function isValidLucideIcon(iconName: string): boolean {
  // Convert kebab-case to PascalCase (e.g., 'help-circle' -> 'HelpCircle')
  const pascalCaseName = iconName
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");

  return pascalCaseName in LucideIcons;
}

/**
 * Get fallback icon for a category when no icon names are provided
 */
function getFallbackIconForCategory(category: string): string {
  const categoryIcons: Record<string, string> = {
    software_development: "code",
    business_development: "briefcase",
    medical_health: "heart",
    legal_law: "gavel",
    maker_prototyping: "wrench",
    marketing_sales: "megaphone",
    finance: "dollar-sign",
    design: "palette",
    electrical_engineering: "zap",
    movies_tv: "tv",
    history: "clock",
    science: "microscope",
    life_coach_psychology: "users",
    cooking_food: "utensils",
    activism: "trending-up",
    general_knowledge: "help-circle",
  };

  return categoryIcons[category] || "help-circle";
}

import type {
  Chat, // Import Chat type
  Message,
  AITaskInitiatedPayload,
  AIMessageUpdatePayload,
  AIBackgroundResponseCompletedPayload,
  AITypingStartedPayload,
  AIMessageReadyPayload,
  AITaskCancelRequestedPayload,
  EmbedUpdatePayload,
  SendEmbedDataPayload,
  AIThinkingChunkPayload,
  AIThinkingCompletePayload,
} from "../types/chat"; // Assuming these types might be moved or are already in a shared types file

// --- Deduplication tracking for embed processing ---
// Track which finalized embeds have already been processed to prevent duplicate key generation.
// This Set is per-tab (in-memory). Cross-tab coordination uses BroadcastChannel below.
const processedFinalizedEmbeds = new Set<string>();
const pendingFinalizedEmbedsByChat = new Map<
  string,
  Map<string, { embedData: EmbedDataPayload; localOnly: boolean }>
>();
const pendingFinalizedEmbedQueuedAtByChat = new Map<string, number>();
const pendingFinalizedEmbedFlushTimersByChat = new Map<
  string,
  ReturnType<typeof setTimeout>
>();
registerWorkspaceCacheClear(() => {
  for (const timer of pendingFinalizedEmbedFlushTimersByChat.values()) clearTimeout(timer);
  pendingFinalizedEmbedFlushTimersByChat.clear();
  pendingFinalizedEmbedQueuedAtByChat.clear();
  pendingFinalizedEmbedsByChat.clear();
});
const SERVER_INCOGNITO_CHAT_ID = "incognito";
const PENDING_FINALIZED_EMBED_RETRY_MS = 2000;
const PENDING_FINALIZED_EMBED_TTL_MS = 120000;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

type OwnerPIIMappingForStorage = {
  placeholder: string;
  original: string;
  type: "COUNTERPARTY";
};

function normalizeOwnerPIIMappings(value: unknown): OwnerPIIMappingForStorage[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const mappings: OwnerPIIMappingForStorage[] = [];

  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const mapping = item as Record<string, unknown>;
    const placeholder = typeof mapping.placeholder === "string" ? mapping.placeholder.trim() : "";
    const original = typeof mapping.original === "string" ? mapping.original.trim() : "";
    if (!placeholder || !original || seen.has(placeholder)) continue;
    seen.add(placeholder);
    mappings.push({ placeholder, original, type: "COUNTERPARTY" });
  }

  return mappings;
}

async function storeOwnerPIIMappingsForEmbed(embedData: EmbedDataPayload): Promise<void> {
  const mappings = normalizeOwnerPIIMappings(embedData.owner_pii_mappings);
  if (mappings.length === 0) return;

  const { embedStore } = await import("./embedStore");
  await embedStore.put(
    `embed_pii:${embedData.embed_id}`,
    {
      embed_id: embedData.embed_id,
      pii_mappings: mappings,
      created_at: Date.now(),
    },
    "code-code" as EmbedType,
  );
}

async function resolveRawChatIdForFinalizedEmbed(
  chatId: string,
): Promise<string | null> {
  if (await chatDB.getChat(chatId)) return chatId;
  if (!SHA256_HEX_RE.test(chatId)) return null;

  const { computeSHA256 } = await import("../message_parsing/utils");
  const allChats = chatListCache.getCache() ?? (await chatDB.getAllChats());
  for (const chat of allChats) {
    if ((await computeSHA256(chat.chat_id)) === chatId.toLowerCase()) {
      return chat.chat_id;
    }
  }
  return null;
}

function queuePendingFinalizedEmbed(
  serviceInstance: ChatSynchronizationService,
  embedData: EmbedDataPayload,
  reason: string,
  localOnly = false,
): boolean {
  if (!embedData.chat_id) return false;

  let pendingForChat = pendingFinalizedEmbedsByChat.get(embedData.chat_id);
  if (!pendingForChat) {
    pendingForChat = new Map<string, { embedData: EmbedDataPayload; localOnly: boolean }>();
    pendingFinalizedEmbedsByChat.set(embedData.chat_id, pendingForChat);
    pendingFinalizedEmbedQueuedAtByChat.set(embedData.chat_id, Date.now());
  }
  pendingForChat.set(embedData.embed_id, { embedData, localOnly });
  schedulePendingFinalizedEmbedsFlush(serviceInstance, embedData.chat_id);
  console.warn(
    `[ChatSyncService:AI] Queued finalized embed ${embedData.embed_id}; ${reason}`,
  );
  return true;
}

async function storeVolatileFinalizedEmbedInMemory(
  serviceInstance: ChatSynchronizationService,
  embedData: EmbedDataPayload,
  reason: string,
): Promise<void> {
  const { embedStore } = await import("./embedStore");
  const embedPayload = embedData as Record<string, unknown>;
  embedStore.setInMemoryOnly(`embed:${embedData.embed_id}`, {
    embed_id: embedData.embed_id,
    type: embedData.type,
    status: embedData.status,
    content: embedData.content,
    text_preview: embedData.text_preview,
    task_id: embedData.task_id,
    embed_ids: embedData.embed_ids,
    parent_embed_id: embedData.parent_embed_id,
    chat_id: embedData.chat_id,
    message_id: embedData.message_id,
    skill_id: embedPayload.skill_id as string | undefined,
    app_id: embedPayload.app_id as string | undefined,
    query: embedPayload.query as string | undefined,
    provider: embedPayload.provider as string | undefined,
    results: embedPayload.results as unknown[] | undefined,
    version_number: embedData.version_number ?? 1,
    createdAt: embedData.createdAt || Date.now(),
    updatedAt: embedData.updatedAt || Date.now(),
  });
  console.info(
    `[ChatSyncService:AI] Stored finalized embed ${embedData.embed_id} in memory only; ${reason}`,
  );
  serviceInstance.dispatchEvent(
    new CustomEvent("embedUpdated", {
      detail: {
        embed_id: embedData.embed_id,
        type: embedData.type,
        chat_id: embedData.chat_id,
        message_id: embedData.message_id,
        status: embedData.status,
        version_number: embedData.version_number ?? 1,
        child_embed_ids: embedData.embed_ids,
        isProcessing: false,
      },
    }),
  );
}

// OPE-360: ai_typing_started payloads queued when the chat shell doesn't yet
// exist on a secondary device. Flushed after the corresponding new_chat_message
// arrives and creates the shell. See `handleNewChatMessageImpl` for the
// consumer side, which calls `flushPendingTypingStartedForChat` below.
const _pendingTypingStarted: Map<string, AITypingStartedPayload> = new Map();
const _pendingTypingStartedTimers: Map<string, ReturnType<typeof setTimeout>> =
  new Map();
const PENDING_TYPING_STARTED_TTL_MS = 5000;

/**
 * OPE-360: Called by the `new_chat_message` handler after it creates the chat
 * shell + caches the chat key on a secondary device. If we previously received
 * an `ai_typing_started` for the same chat but had to drop it (because the
 * shell didn't exist yet), re-run the typing-started handler now so the
 * encrypted title/icon/category get written to the local chat record.
 *
 * Without this, the sidebar on the secondary device is stuck on
 * "Processing..." until the next page reload — even though the title was
 * delivered in the typing-started payload all along.
 */
export async function flushPendingTypingStartedForChat(
  serviceInstance: ChatSynchronizationService,
  chatId: string,
): Promise<void> {
  const queued = _pendingTypingStarted.get(chatId);
  if (!queued) return;
  _pendingTypingStarted.delete(chatId);
  const timer = _pendingTypingStartedTimers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    _pendingTypingStartedTimers.delete(chatId);
  }
  console.info(
    `[ChatSyncService:AI] OPE-360: Flushing queued ai_typing_started for chat ${chatId} now that the shell exists`,
  );
  try {
    await handleAITypingStartedImpl(serviceInstance, queued);
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] OPE-360: Error flushing queued ai_typing_started for chat ${chatId}:`,
      error,
    );
  }
}

export async function flushPendingFinalizedEmbedsForChat(
  serviceInstance: ChatSynchronizationService,
  chatId: string,
): Promise<void> {
  const owner = getWorkspaceCacheIdentity();
  if (!owner) return;
  let pendingQueueChatId = chatId;
  let pendingForChat = pendingFinalizedEmbedsByChat.get(pendingQueueChatId);
  if (
    !pendingForChat &&
    !SHA256_HEX_RE.test(chatId) &&
    (await chatDB.getChat(chatId))
  ) {
    const { computeSHA256 } = await import("../message_parsing/utils");
    const hashedChatId = await computeSHA256(chatId);
    pendingForChat = pendingFinalizedEmbedsByChat.get(hashedChatId);
    if (pendingForChat) {
      pendingQueueChatId = hashedChatId;
    }
  }
  if (!pendingForChat) return;

  const rawChatId = await resolveRawChatIdForFinalizedEmbed(pendingQueueChatId);
  if (!rawChatId || owner !== getWorkspaceCacheIdentity()) return;

  console.info(
    `[ChatSyncService:AI] Flushing ${pendingForChat.size} finalized embed(s) queued for chat ${pendingQueueChatId}`,
  );
  let processedThisPass = false;
  do {
    processedThisPass = false;
    for (const [embedId, { embedData, localOnly }] of Array.from(pendingForChat)) {
      if (owner !== getWorkspaceCacheIdentity()) return;
      try {
        const payloadForRawChat: EmbedDataPayload = {
          ...embedData,
          chat_id: rawChatId,
        };
        await handleSendEmbedDataImpl(
          serviceInstance,
          payloadForRawChat as unknown as SendEmbedDataPayload,
          undefined,
          { localOnly },
        );
        if (owner !== getWorkspaceCacheIdentity()) return;
        if (isEmbedAlreadyProcessed(embedId, embedData.version_number)) {
          pendingForChat.delete(embedId);
          processedThisPass = true;
        }
      } catch (error) {
        console.warn(
          `[ChatSyncService:AI] Failed to flush queued finalized embed ${embedData.embed_id} for chat ${pendingQueueChatId}:`,
          error,
        );
      }
    }
  } while (processedThisPass && pendingForChat.size > 0);
  if (pendingForChat.size === 0) {
    pendingFinalizedEmbedsByChat.delete(pendingQueueChatId);
    pendingFinalizedEmbedQueuedAtByChat.delete(pendingQueueChatId);
  }
}

function schedulePendingFinalizedEmbedsFlush(
  serviceInstance: ChatSynchronizationService,
  chatId: string,
): void {
  if (pendingFinalizedEmbedFlushTimersByChat.has(chatId)) return;
  const owner = getWorkspaceCacheIdentity();

  const timer = setTimeout(() => {
    pendingFinalizedEmbedFlushTimersByChat.delete(chatId);
    void (async () => {
      const pendingForChat = pendingFinalizedEmbedsByChat.get(chatId);
      if (!pendingForChat) return;

      const rawChatId = await resolveRawChatIdForFinalizedEmbed(chatId);
      if (!owner || owner !== getWorkspaceCacheIdentity()) return;
      const key = rawChatId && await chatKeyManager.getKey(rawChatId);
      if (owner !== getWorkspaceCacheIdentity()) return;
      if (key) await flushPendingFinalizedEmbedsForChat(serviceInstance, chatId);

      if (owner !== getWorkspaceCacheIdentity() || !pendingFinalizedEmbedsByChat.has(chatId)) return;
      const queuedAt = pendingFinalizedEmbedQueuedAtByChat.get(chatId) ?? Date.now();
      if (Date.now() - queuedAt >= PENDING_FINALIZED_EMBED_TTL_MS) {
        pendingFinalizedEmbedsByChat.delete(chatId);
        pendingFinalizedEmbedQueuedAtByChat.delete(chatId);
        console.warn(
          `[ChatSyncService:AI] Dropped queued finalized embed payloads for chat ${chatId} after waiting ${PENDING_FINALIZED_EMBED_TTL_MS}ms for the chat shell/key`,
        );
        return;
      }

      schedulePendingFinalizedEmbedsFlush(serviceInstance, chatId);
    })().catch((error) => {
      console.warn(
        `[ChatSyncService:AI] Queued finalized embed retry failed for chat ${chatId}:`,
        error,
      );
    });
  }, PENDING_FINALIZED_EMBED_RETRY_MS);
  pendingFinalizedEmbedFlushTimersByChat.set(chatId, timer);
}

// --- Cross-tab embed processing deduplication ---
// Prevents redundant encrypt+store work when multiple tabs receive the same send_embed_data.
// With deterministic HKDF keys both tabs derive the same key, so correctness is not at risk,
// but this avoids duplicate server writes and wasted CPU on the second tab.
let embedBroadcastChannel: BroadcastChannel | null = null;
try {
  if (typeof BroadcastChannel !== "undefined") {
    embedBroadcastChannel = new BroadcastChannel("openmates_embed_dedup_v1");
    embedBroadcastChannel.onmessage = (event) => {
      const { type, embedId, processingKey } = event.data || {};
      if (type === "embed_processed" && typeof processingKey === "string") {
        processedFinalizedEmbeds.add(processingKey);
        return;
      }
      if (type === "embed_processed" && typeof embedId === "string") {
        processedFinalizedEmbeds.add(embedId);
      }
    };
  }
} catch {
  // BroadcastChannel not available (SSR, older browser) — dedup is per-tab only
}

// --- Thinking content buffering (cross-device persistence) ---
// We buffer thinking content per message_id so we can:
// 1) Stream updates to the active chat immediately (UI),
// 2) Persist the completed thinking content to IndexedDB on ALL devices,
//    so reopening the chat shows the thinking section.
type ThinkingBufferEntry = {
  chatId: string;
  content: string;
  signature?: string | null;
  totalTokens?: number | null;
};
const thinkingBufferByMessageId = new Map<string, ThinkingBufferEntry>();

/**
 * Persist completed thinking content into IndexedDB so it syncs across devices.
 * This intentionally runs outside ActiveChat so background tabs/devices still store it.
 *
 * IMPORTANT: Uses updateMessageRawFields() instead of getMessage()→spread→saveMessage().
 * saveMessage() calls encryptMessageFields() → getOrGenerateChatKey(). If the chat key
 * is transiently absent from the in-memory cache, getOrGenerateChatKey() silently
 * generates a new random key and re-encrypts the message with it — while
 * encrypted_chat_key still holds the original key. This causes "[Content decryption
 * failed]" on the sender's device. updateMessageRawFields() patches only the specified
 * non-encrypted fields in-place with no key operations whatsoever.
 *
 * If the assistant message doesn't exist in IndexedDB yet (early streaming), a minimal
 * placeholder is created via the fallback parameter. The streaming handler will later
 * fill in encrypted_content via its own saveMessage() call on a freshly generated
 * assistant message (where no existing encrypted content is at risk).
 */
async function persistThinkingToDb(
  messageId: string,
  chatId: string,
  entry: ThinkingBufferEntry,
): Promise<void> {
  try {
    // Build the set of non-encrypted metadata fields to write.
    const thinkingFields: Partial<Message> = {
      thinking_content: entry.content,
      thinking_signature: entry.signature || undefined,
      has_thinking: !!entry.content,
    };
    if (entry.totalTokens !== undefined && entry.totalTokens !== null) {
      thinkingFields.thinking_token_count = entry.totalTokens;
    }

    // Minimal fallback used only when the assistant message placeholder doesn't exist yet.
    const fallback: Omit<Message, "message_id"> = {
      chat_id: chatId,
      role: "assistant",
      created_at: Math.floor(Date.now() / 1000),
      status: "processing",
      encrypted_content: "",
    };

    await chatDB.updateMessageRawFields(messageId, thinkingFields, fallback);
    console.debug(
      `[ChatSyncService:AI] ✅ Persisted thinking content for message ${messageId} (chat ${chatId})`,
    );
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] Error persisting thinking content for message ${messageId}:`,
      error,
    );
  }
}

/**
 * Check if a finalized embed has already been processed
 */
function getEmbedProcessingKey(
  embedId: string,
  versionNumber?: number | null,
): string {
  return typeof versionNumber === "number"
    ? `${embedId}:v${versionNumber}`
    : embedId;
}

function isEmbedAlreadyProcessed(
  embedId: string,
  versionNumber?: number | null,
): boolean {
  return processedFinalizedEmbeds.has(
    getEmbedProcessingKey(embedId, versionNumber),
  );
}

/**
 * Mark an embed as processed (for finalized embeds only).
 * Also broadcasts to other tabs via BroadcastChannel so they skip redundant work.
 */
function markEmbedAsProcessed(
  embedId: string,
  versionNumber?: number | null,
): void {
  const processingKey = getEmbedProcessingKey(embedId, versionNumber);
  processedFinalizedEmbeds.add(processingKey);
  try {
    embedBroadcastChannel?.postMessage({
      type: "embed_processed",
      embedId,
      processingKey,
    });
  } catch {
    // BroadcastChannel may be closed — non-fatal
  }
}

/**
 * Clear processed embeds tracking (e.g., on logout)
 */
export function clearProcessedEmbedsTracking(): void {
  processedFinalizedEmbeds.clear();
}

/**
 * Remove a single embed from the processed-embeds set.
 *
 * Called by AppSkillUseRenderer before issuing a `request_embed` after a
 * decryption failure. Without this, the fresh `send_embed_data` response from
 * the server would be silently dropped by `isEmbedAlreadyProcessed`, preventing
 * re-encryption and re-storage of the embed with a valid key.
 */
export function unmarkEmbedAsProcessed(embedId: string): void {
  processedFinalizedEmbeds.delete(embedId);
  for (const processingKey of Array.from(processedFinalizedEmbeds)) {
    if (processingKey.startsWith(`${embedId}:v`)) {
      processedFinalizedEmbeds.delete(processingKey);
    }
  }
}

// --- AI Task and Stream Event Handler Implementations ---

function finishIndependentReplyView(
  service: ChatSynchronizationService,
  taskId: string,
  status: string,
  fallback?: IndependentReplyView,
  expectedChatId?: string,
): boolean {
  const view = service.finishIndependentReply(taskId, fallback, expectedChatId);
  if (!view) return false;
  service.dispatchEvent(new CustomEvent("aiTaskEnded", {
    detail: { ...view, status, independentReply: true },
  }));
  return true;
}

function finishIndependentStream(
  service: ChatSynchronizationService,
  payload: AIMessageUpdatePayload | AIBackgroundResponseCompletedPayload,
): boolean {
  const status = payload.interrupted_by_revocation ? "cancelled"
    : payload.interrupted_by_soft_limit ? "timed_out" : "completed";
  return finishIndependentReplyView(service, payload.task_id, status, {
    chatId: payload.chat_id, taskId: payload.task_id, userMessageId: payload.user_message_id,
  });
}

export function handleAITaskInitiatedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AITaskInitiatedPayload,
): void {
  console.info("[ChatSyncService:AI] Received 'ai_task_initiated':", payload);
  if (payload.independent_reply === true) {
    if (!serviceInstance.observeIndependentReply({
      chatId: payload.chat_id, taskId: payload.ai_task_id, userMessageId: payload.user_message_id,
    })) return;
  } else {
    if (!noteChatMetadataTurn(payload.chat_id, payload.ai_task_id, payload.user_message_id)) return;
    serviceInstance.activeAITasks.set(payload.chat_id, {
      taskId: payload.ai_task_id,
      userMessageId: payload.user_message_id,
    });
  }
  serviceInstance.dispatchEvent(
    new CustomEvent("aiTaskInitiated", { detail: payload }),
  );
  messageAccepted(payload.user_message_id);
}

// --- Thinking/Reasoning Event Handlers ---
// These handlers process thinking content from thinking models (Gemini, Anthropic Claude)
// Thinking content is streamed to a separate channel and displayed above the main response

/**
 * Handle thinking content chunks from thinking models.
 * Dispatches 'aiThinkingChunk' event for ActiveChat to display.
 */
export function handleAIThinkingChunkImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AIThinkingChunkPayload,
): void {
  const messageId = payload.message_id || payload.task_id;
  const contentLength = payload.content?.length || 0;
  const contentPreview =
    payload.content?.substring(0, 80).replace(/\n/g, "\\n") || "(empty)";

  console.log(
    `[ChatSyncService:AI] 🧠 THINKING CHUNK | ` +
      `chat_id: ${payload.chat_id} | ` +
      `task_id: ${payload.task_id} | ` +
      `message_id: ${messageId} | ` +
      `content_length: ${contentLength} chars | ` +
      `preview: "${contentPreview}${contentLength > 80 ? "..." : ""}"`,
  );

  // Buffer thinking content so we can persist on completion.
  // This runs for ALL devices, not just the active chat tab.
  const existing = thinkingBufferByMessageId.get(messageId);
  const updatedEntry: ThinkingBufferEntry = {
    chatId: payload.chat_id,
    content: (existing?.content || "") + (payload.content || ""),
    signature: existing?.signature,
    totalTokens: existing?.totalTokens,
  };
  thinkingBufferByMessageId.set(messageId, updatedEntry);

  // Dispatch event for ActiveChat component to display thinking content
  serviceInstance.dispatchEvent(
    new CustomEvent("aiThinkingChunk", { detail: payload }),
  );
}

/**
 * Handle thinking completion from thinking models.
 * Contains the signature (if provided) and total token count for cost tracking.
 * Dispatches 'aiThinkingComplete' event for ActiveChat to finalize thinking display.
 */
export function handleAIThinkingCompleteImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AIThinkingCompletePayload,
): void {
  const messageId = payload.message_id || payload.task_id;
  console.log(
    `[ChatSyncService:AI] 🧠 THINKING COMPLETE | ` +
      `chat_id: ${payload.chat_id} | ` +
      `task_id: ${payload.task_id} | ` +
      `message_id: ${messageId} | ` +
      `has_signature: ${!!payload.signature} | ` +
      `total_tokens: ${payload.total_tokens || "unknown"}`,
  );

  // Update the buffer with signature/token metadata for persistence.
  const existing = thinkingBufferByMessageId.get(messageId);
  if (existing) {
    thinkingBufferByMessageId.set(messageId, {
      ...existing,
      signature: payload.signature ?? existing.signature,
      totalTokens: payload.total_tokens ?? existing.totalTokens,
    });
  }

  // Dispatch event for ActiveChat component to finalize thinking
  serviceInstance.dispatchEvent(
    new CustomEvent("aiThinkingComplete", { detail: payload }),
  );

  // Persist completed thinking content to IndexedDB so it's available after reload/sync.
  const entryToPersist = thinkingBufferByMessageId.get(messageId);
  if (entryToPersist) {
    void persistThinkingToDb(messageId, payload.chat_id, entryToPersist);
  } else {
    console.warn(
      `[ChatSyncService:AI] Thinking complete received with no buffered content for message ${messageId}`,
    );
  }
}
// --- End Thinking/Reasoning Event Handlers ---

export function handleAIMessageUpdateImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AIMessageUpdatePayload,
): void {
  // Receiving an AI streaming chunk is proof the WebSocket connection is alive.
  // Notify the WebSocket service so it doesn't fire a pong timeout mid-stream
  // (the server may delay its pong response while busy pushing chunks).
  webSocketService.notifyDataActivity();
  recordRecoveryFinalTimestamp(payload);

  // 🔍 STREAMING DEBUG: Log chunk reception with detailed info
  const contentLength = payload.full_content_so_far?.length || 0;
  const contentPreview =
    payload.full_content_so_far?.substring(0, 100).replace(/\n/g, "\\n") ||
    "(empty)";
  const timestamp = new Date().toISOString();

  console.log(
    `[ChatSyncService:AI] 🔵 CHUNK RECEIVED | ` +
      `seq: ${payload.sequence} | ` +
      `chat_id: ${payload.chat_id} | ` +
      `message_id: ${payload.message_id} | ` +
      `content_length: ${contentLength} chars | ` +
      `is_final: ${payload.is_final_chunk} | ` +
      `timestamp: ${timestamp} | ` +
      `preview: "${contentPreview}${contentLength > 100 ? "..." : ""}"`,
  );

  const { suggested_followup_message: _privateSuggestion, ...chunkPayloadForLog } = payload;
  console.debug("[ChatSyncService:AI] Full payload:", chunkPayloadForLog);

  if (payload.independent_reply === true && !payload.is_final_chunk) {
    serviceInstance.observeIndependentReply({
      chatId: payload.chat_id, taskId: payload.task_id, userMessageId: payload.user_message_id,
    });
  }

  // Dispatch event for ActiveChat component
  console.log(
    `[ChatSyncService:AI] 🟢 Dispatching 'aiMessageChunk' event (seq: ${payload.sequence})`,
  );
  serviceInstance.dispatchEvent(
    new CustomEvent("aiMessageChunk", { detail: payload }),
  );

  // Process embeds from content if present (streaming or final)
  if (payload.full_content_so_far && payload.independent_reply !== true) {
    processEmbedsFromContent(payload.full_content_so_far).catch((err) => {
      console.error(
        "[ChatSyncService:AI] Error processing embeds from AI message chunk:",
        err,
      );
    });
  }

  if (payload.is_final_chunk) {
    console.log(
      `[ChatSyncService:AI] 🏁 FINAL CHUNK received (seq: ${payload.sequence}, total_length: ${contentLength} chars)`,
    );

    // The current message is final, but the user turn is still running while a
    // client-executed skill resumes inference. The next task replaces this map
    // entry; only a genuine final or cancellation ends the processing status.
    if (payload.awaiting_async_skill_continuation && !payload.interrupted_by_revocation
        && !payload.interrupted_by_soft_limit && !payload.rejection_reason) return;

    if (payload.independent_reply === true) {
      if (finishIndependentStream(serviceInstance, payload) && !payload.interrupted_by_revocation) replyFinished();
      return;
    }

    const taskInfo = serviceInstance.activeAITasks.get(payload.chat_id);
    if (taskInfo && taskInfo.taskId !== payload.task_id) {
      console.warn(`[ChatSyncService:AI] Ignoring stale final chunk for task ${payload.task_id}; ${taskInfo.taskId} is active in chat ${payload.chat_id}.`);
      return;
    }

    completeChatMetadataTurn(payload.chat_id, payload.task_id);

    // Remember the successful final source even without a main suggestion, so
    // this turn's fresh post-processing can supply an encrypted fallback.
    void persistComposerGhostSuggestion(payload, serviceInstance, (suggestion) => {
      serviceInstance.dispatchEvent(new CustomEvent("composerGhostSuggestion", {
        detail: { chat_id: payload.chat_id, ...suggestion },
      }));
    }).catch((error) => console.warn("[ChatSyncService:AI] Could not save encrypted composer suggestion", error));

    // Clear typing on a terminal final even if task tracking was missed.
    // Previously, clearTyping was only called if taskInfo existed AND task IDs matched,
    // which caused the typing indicator to persist forever if:
    // 1. ai_task_initiated event was missed (websocket hiccup)
    // 2. Task IDs didn't match for some reason
    // A resumed turn's final carries the shared assistant message id, while
    // typing is keyed to the running task id; match either, or the same turn.
    aiTypingStore.clearTypingForTurn(
      payload.chat_id, [payload.message_id, payload.task_id], payload.user_message_id,
    );
    console.info(
      `[ChatSyncService:AI] Typing status cleared for chat ${payload.chat_id} (message_id: ${payload.message_id})`,
    );

    // Clean up task tracking if we have matching task info
    if (taskInfo && taskInfo.taskId === payload.task_id) {
      serviceInstance.activeAITasks.delete(payload.chat_id);
      serviceInstance.dispatchEvent(
        new CustomEvent("aiTaskEnded", {
          detail: {
            chatId: payload.chat_id,
            taskId: payload.task_id,
            userMessageId: taskInfo.userMessageId,
            status: payload.interrupted_by_revocation
              ? "cancelled"
              : payload.interrupted_by_soft_limit
                ? "timed_out"
                : "completed",
          },
        }),
      );
      console.info(
        `[ChatSyncService:AI] AI Task ${payload.task_id} for chat ${payload.chat_id} considered ended due to final chunk marker.`,
      );
      if (!payload.interrupted_by_revocation) replyFinished();
    } else {
      // Task info missing or mismatched - still dispatch event but log warning
      console.warn(
        `[ChatSyncService:AI] ⚠️ Task tracking mismatch for chat ${payload.chat_id}: taskInfo=${taskInfo ? `{taskId: ${taskInfo.taskId}}` : "undefined"}, payload.task_id=${payload.task_id}`,
      );

      serviceInstance.dispatchEvent(
        new CustomEvent("aiTaskEnded", {
          detail: {
            chatId: payload.chat_id,
            taskId: payload.task_id,
            userMessageId: payload.user_message_id,
            status: payload.interrupted_by_revocation
              ? "cancelled"
              : payload.interrupted_by_soft_limit
                ? "timed_out"
                : "completed",
          },
        }),
      );
    }
  }
}

/**
 * Process content to extract and fetch embeds found in JSON code blocks (new architecture)
 * and TOON blocks (legacy format)
 */
async function processEmbedsFromContent(content: string): Promise<void> {
  // NEW ARCHITECTURE: Find JSON code blocks with embed references
  // Format: ```json\n{"type": "app_skill_use", "embed_id": "..."}\n```
  const jsonBlockRegex = /```json\n([\s\S]*?)\n```/g;
  let jsonMatch;

  while ((jsonMatch = jsonBlockRegex.exec(content)) !== null) {
    const jsonContent = jsonMatch[1];
    try {
      const embedRef = JSON.parse(jsonContent.trim());
      // Check if this is an embed reference (has type and embed_id)
      if (embedRef.type && embedRef.embed_id) {
        console.debug(
          `[ChatSyncService:AI] Found embed reference in JSON block: ${embedRef.embed_id} (${embedRef.type})`,
        );

        // Request embed data from server via WebSocket
        await requestEmbedFromServer(embedRef.embed_id);
      }
    } catch (e) {
      // Not a valid embed reference, continue
      console.debug(
        "[ChatSyncService:AI] JSON block is not an embed reference:",
        e,
      );
    }
  }

  // LEGACY: Find toon blocks (backward compatibility)
  const toonBlockRegex = /```toon\n([\s\S]*?)\n```/g;
  let toonMatch;

  while ((toonMatch = toonBlockRegex.exec(content)) !== null) {
    const toonContent = toonMatch[1];
    try {
      // We need to find the embed_id associated with this toon content.
      // Look for embed_reference field which contains the ID
      // embed_reference: "{\"type\": \"app_skill_use\", \"embed_id\": \"...\"}"
      // We handle both escaped quotes (in JSON string) and regular quotes
      const embedIdMatch = toonContent.match(
        /embed_id\\?":\s*\\?"([a-f0-9-]+)\\?"/,
      );

      if (embedIdMatch && embedIdMatch[1]) {
        const embedId = embedIdMatch[1];
        const typeMatch = toonContent.match(/type\\?":\s*\\?"([a-z_]+)\\?"/);
        const type = typeMatch ? typeMatch[1] : "app_skill_use";

        console.debug(
          `[ChatSyncService:AI] Found embed in TOON block: ${embedId} (${type})`,
        );

        await storeEmbed({
          embed_id: embedId,
          type: type,
          status: "finished", // Assume finished if we got the response
          content: toonContent, // Store the raw TOON content
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
      }
    } catch (e) {
      console.error("[ChatSyncService:AI] Error processing TOON block:", e);
    }
  }
}

/**
 * Request embed data from server via WebSocket
 * Server will respond with the vault-encrypted embed from cache
 */
async function requestEmbedFromServer(embedId: string): Promise<void> {
  try {
    // Check if embed already exists in local store
    const { embedStore } = await import("./embedStore");
    const existingEmbedRaw = await embedStore.get(`embed:${embedId}`);
    const existingEmbed =
      existingEmbedRaw && typeof existingEmbedRaw !== "string"
        ? existingEmbedRaw
        : null;

    if (existingEmbed && existingEmbed.status === "finished") {
      console.debug(
        `[ChatSyncService:AI] Embed ${embedId} already in local store with finished status, skipping fetch`,
      );
      return;
    }

    // Send request to server via WebSocket
    const { requestEmbedFromServerOnce } = await import("./embedResolver");
    await requestEmbedFromServerOnce(embedId, "ai-handler-recovery");

    console.debug(
      `[ChatSyncService:AI] Requested embed ${embedId} from server via WebSocket`,
    );
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] Error requesting embed ${embedId} from server:`,
      error,
    );
  }
}

/**
 * Handles background AI response completion for inactive chats.
 * This allows AI processing to continue when user switches chats,
 * storing the completed response in IndexedDB for later retrieval.
 */
export async function handleAIBackgroundResponseCompletedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AIBackgroundResponseCompletedPayload,
): Promise<void> {
  console.info(
    "[ChatSyncService:AI] Received 'ai_background_response_completed' for inactive chat:",
    payload,
  );

  try {
    if (payload.recovery_protocol_version === 1 && payload.recovery_job_id) {
      recordRecoveryFinalTimestamp({ ...payload, is_final_chunk: true });
      if (payload.independent_reply === true) finishIndependentStream(serviceInstance, payload);
      console.info(
        `[ChatSyncService:AI] Deferring epoch-1 background completion ${payload.message_id} to sealed recovery job ${payload.recovery_job_id}`,
      );
      return;
    }

    // In a sealed-recovery turn (recovery_turn_id set) the server seals every
    // terminal reply into a recovery record and marks it with a recovery
    // protocol version. A completion without one is an interim agent step
    // (awaiting an async skill or child chats): the server keeps it out of
    // storage and rejects a client write for it. The continuation reuses the
    // same assistant message id, and a local "synced" interim copy would
    // outrank the real final in the message policy, so this device waits for
    // the sealed final. Task and typing state stay as they are. Legacy turns
    // keep the client-persisted interim below.
    if (payload.recovery_turn_id && payload.recovery_protocol_version == null) {
      console.info(
        `[ChatSyncService:AI] Skipping interim background completion ${payload.message_id}: no sealed recovery record yet`,
      );
      return;
    }

    // Get chat from DB or incognito service to update messages_v
    let chat: Chat | null = null;
    let isIncognitoChat = false;

    // First check if it's an incognito chat
    const { incognitoChatService } = await import("./incognitoChatService");
    try {
      chat = await incognitoChatService.getChat(payload.chat_id);
      if (chat) {
        isIncognitoChat = true;
      }
    } catch {
      // Not an incognito chat, continue to check IndexedDB
    }

    // If not found in incognito service, check IndexedDB
    if (!chat) {
      chat = await chatDB.getChat(payload.chat_id);
    }

    if (!chat) {
      console.error(
        `[ChatSyncService:AI] Chat ${payload.chat_id} not found in DB or incognito service for background response`,
      );
      return;
    }

    // Get the category and model_name from the payload first (most reliable source),
    // then fall back to typing store if not available (e.g., for older payloads)
    const { get } = await import("svelte/store");
    const typingStatus = get(aiTypingStore);
    let category =
      payload.category ||
      (typingStatus?.chatId === payload.chat_id
        ? typingStatus.category
        : undefined);
    const modelName =
      payload.model_name ||
      (typingStatus?.chatId === payload.chat_id
        ? typingStatus.modelName
        : undefined);

    console.debug(
      `[ChatSyncService:AI] Background response model_name: "${modelName}" for message ${payload.message_id}`,
    );

    // CRITICAL FIX for Issue 2: If category not in typing store (because user switched chats),
    // decrypt the category from the chat's encrypted_category field
    // KEYS-04: converted from getKeySync to withKey for key-before-content guarantee
    if (!category && chat.encrypted_category) {
      try {
        await chatKeyManager.withKey(
          payload.chat_id,
          "decrypt-ai-category",
          async (chatKey) => {
                        category =
              (await decryptWithChatKey(chat.encrypted_category!, chatKey)) ||
              undefined;
            console.info(
              `[ChatSyncService:AI] Retrieved category from chat metadata for background response: ${category}`,
            );
          },
        );
      } catch (error) {
        console.error(
          `[ChatSyncService:AI] Failed to decrypt category from chat metadata:`,
          error,
        );
      }
    }

    // Process embeds from full content
    if (payload.full_content) {
      await processEmbedsFromContent(payload.full_content);
    }

    // CRITICAL: Retrieve thinking content from buffer if available
    // Thinking content was buffered separately via aiThinkingChunk/aiThinkingComplete events
    // and must be attached to the final message for persistence and cross-device sync.
    const thinkingEntry = thinkingBufferByMessageId.get(payload.message_id);

    // Create the completed AI message
    // CRITICAL: Store AI response as markdown string, not Tiptap JSON
    // Tiptap JSON is only for UI rendering, never stored in database
    // For rejection messages (e.g., insufficient credits), use role 'system' and status 'waiting_for_user'
    const isRejection = !!payload.rejection_reason;
    const aiMessage: Message = {
      message_id: payload.message_id,
      chat_id: payload.chat_id,
      user_message_id: payload.user_message_id,
      role: isRejection ? "system" : "assistant",
      category: category || undefined,
      model_name: modelName || undefined,
      content: payload.full_content, // Store as markdown string, not Tiptap JSON
      status: isRejection ? "waiting_for_user" : "synced",
      created_at: payload.created_at ?? Math.floor(Date.now() / 1000),
      // Note: encrypted fields will be populated by encryptMessageFields in chatDB.saveMessage()
      // Do NOT set encrypted_* fields here as they should only exist after encryption
      encrypted_content: "", // Will be set by encryption
      // Attach thinking content from buffer (for thinking models like Gemini, Claude)
      thinking_content: thinkingEntry?.content || undefined,
      thinking_signature: thinkingEntry?.signature || undefined,
      thinking_token_count: thinkingEntry?.totalTokens ?? undefined,
      has_thinking: !!thinkingEntry?.content,
    };

    // A reply this device already stored in full was shown here before (for
    // example heard live in a call); a replayed completion is not announced.
    const storedBefore = !isIncognitoChat && isFinalizedChatMessage(await chatDB.getMessage(payload.message_id));

    // Save message to IndexedDB or incognito service.
    // Use aiMessage.created_at as the sort timestamp so last_edited_overall_timestamp
    // is consistent with the message's own timestamp (both set at delivery time).
    // This avoids two separate Date.now() calls that could differ by a few ms.
    const newLastEdited = aiMessage.created_at;
    if (isIncognitoChat) {
      // Save to incognito service (no encryption needed for incognito chats)
      await incognitoChatService.addMessage(payload.chat_id, aiMessage);
      const newMessagesV = (chat.messages_v || 0) + 1;
      await incognitoChatService.updateChat(payload.chat_id, {
        messages_v: newMessagesV,
        last_edited_overall_timestamp: newLastEdited,
      });
      chat.messages_v = newMessagesV;
      chat.last_edited_overall_timestamp = newLastEdited;
      console.info(
        `[ChatSyncService:AI] Saved background AI response to incognito service for chat ${payload.chat_id}`,
      );
    } else {
      // Save message to IndexedDB (encryption handled by chatDB)
      // This will encrypt all fields including encrypted_category
      await chatDB.saveMessage(aiMessage);
      console.info(
        `[ChatSyncService:AI] Saved background AI response to DB for chat ${payload.chat_id} with category: ${category || "none"}`,
      );

      // MESSAGES_V HANDLING: Do NOT increment messages_v locally here.
      // The server atomically increments messages_v via Redis HINCRBY and
      // broadcasts the authoritative value in the `chat_message_added` event.
      // The handler `handleChatMessageReceivedImpl` is the SOLE writer of
      // messages_v for non-incognito chats. Local increments cause drift
      // when this code and the broadcast handler race against each other.
      // Only update last_edited_overall_timestamp (safe, no version drift risk).
      //
      // CRITICAL: Re-read the current chat before writing to avoid clobbering
      // messages_v that `handleChatMessageReceivedImpl` may have set since our
      // initial read at line 758. The stale `chat` object still has the pre-save
      // version, so spreading it would overwrite the authoritative value.
      const currentChat = (await chatDB.getChat(payload.chat_id)) || chat;
      const updatedChat: Chat = {
        ...currentChat,
        last_edited_overall_timestamp: newLastEdited,
      };
      await chatDB.updateChat(updatedChat);
      chat = updatedChat;
      console.info(
        `[ChatSyncService:AI] Updated chat ${payload.chat_id} last_edited timestamp (messages_v=${chat.messages_v} — owned by chat_message_added handler)`,
      );
    }

    // Keep the chat processing while this finalized interim message awaits a
    // client skill continuation. A later task initiation replaces the entry.
    const taskInfo = serviceInstance.activeAITasks.get(payload.chat_id);
    const taskMatchesBackgroundResponse = taskInfo?.taskId === payload.task_id;
    const interimContinuation = payload.awaiting_async_skill_continuation === true
      && !payload.interrupted_by_revocation && !payload.interrupted_by_soft_limit
      && !payload.rejection_reason;
    const staleTask = Boolean(taskInfo && !taskMatchesBackgroundResponse);
    if (taskMatchesBackgroundResponse && !interimContinuation) {
      serviceInstance.activeAITasks.delete(payload.chat_id);
      console.info(
        `[ChatSyncService:AI] Cleared active AI task for chat ${payload.chat_id}`,
      );
    }

    // Clear typing status using message_id (which is what setTyping stores as aiMessageId)
    // Previously used task_id which caused mismatch - typing indicator wouldn't clear
    if (!interimContinuation && !staleTask) {
      aiTypingStore.clearTypingForTurn(
        payload.chat_id, [payload.message_id, payload.task_id], payload.user_message_id,
      );
    }

    // Dispatch chatUpdated event to notify UI (e.g., update chat list)
    // This will NOT update ActiveChat if the chat is not currently open
    serviceInstance.dispatchEvent(
      new CustomEvent("chatUpdated", {
        detail: {
          chat_id: payload.chat_id,
          chat: chat,
          newMessage: aiMessage,
          type: "background_ai_completion",
        },
      }),
    );

    // Dispatch aiTaskEnded event for cleanup
    if (!interimContinuation && !staleTask) {
      serviceInstance.dispatchEvent(
        new CustomEvent("aiTaskEnded", {
          detail: {
            chatId: payload.chat_id,
            taskId: payload.task_id,
            userMessageId: payload.user_message_id,
            status: payload.interrupted_by_revocation
              ? "cancelled"
              : payload.interrupted_by_soft_limit
                ? "timed_out"
                : "completed",
          },
        }),
      );
    }

    // Show notification and increment unread count for background chat completion.
    // Sub-chats run as parent-owned background workers; they should only notify when
    // they explicitly ask for user input, which is handled by awaiting_user_input.
    // The visible-chat check is a safety guard in case the user switched back
    // to this chat between the server sending the event and us processing it.
    const chatIsVisible = isChatVisiblyActive(payload.chat_id);
    const announce = announceChatMessageOnce(payload.chat_id, payload.message_id, chatIsVisible || storedBefore);
    if (announce && !chat.is_sub_chat && !chat.parent_id) {
      console.debug(
        `[ChatSyncService:AI] Showing notification for background chat ${payload.chat_id}`,
      );

      // Increment unread count for this chat
      unreadMessagesStore.incrementUnread(payload.chat_id, payload.message_id);

      // Extract a preview from the AI response content (first ~120 chars, strip markdown)
      let messagePreview = "New AI response ready";
      if (
        payload.full_content &&
        payload.full_content !== "chat.an_error_occured"
      ) {
        // Strip markdown formatting for a clean preview
        const plainText = payload.full_content
          .replace(/#{1,6}\s+/g, "") // Remove headings
          .replace(/\*\*(.+?)\*\*/g, "$1") // Remove bold
          .replace(/\*(.+?)\*/g, "$1") // Remove italic
          .replace(/`{1,3}[^`]*`{1,3}/g, "") // Remove code
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1") // Links -> text
          .replace(/!\[[^\]]*\]\([^)]+\)/g, "") // Remove images
          .replace(/>\s+/g, "") // Remove blockquotes
          .replace(/[-*+]\s+/g, "") // Remove list markers
          .replace(/\n+/g, " ") // Collapse newlines
          .trim();
        if (plainText.length > 0) {
          messagePreview =
            plainText.length > 120
              ? plainText.substring(0, 120) + "..."
              : plainText;
        }
      }

      // Get the decrypted chat title if available
      // KEYS-04: converted from getKeySync to withKey for key-before-content guarantee
      let chatTitle = "New message";
      if (chat.title) {
        chatTitle = chat.title;
      } else if (chat.encrypted_title) {
        try {
          await chatKeyManager.withKey(
            payload.chat_id,
            "decrypt-ai-notification-title",
            async (chatKey) => {
                            const decryptedTitle = await decryptWithChatKey(
                chat.encrypted_title!,
                chatKey,
              );
              if (decryptedTitle) {
                chatTitle = decryptedTitle;
              }
            },
          );
        } catch (titleError) {
          console.debug(
            "[ChatSyncService:AI] Could not decrypt chat title for notification, using fallback:",
            titleError,
          );
        }
      }

      // Show in-app notification with message preview and mate category for profile image
      noteChatMessageCard("ai-completed", payload.chat_id);
      notificationStore.chatMessage(
        payload.chat_id,
        chatTitle,
        messagePreview,
        undefined, // avatarUrl - not used, we use category-based profile images
        category || chat.category || undefined, // Mate category for the profile image
      );
    }

    console.info(
      `[ChatSyncService:AI] Background AI response processing completed for chat ${payload.chat_id}`,
    );

    // CRITICAL: Send encrypted AI response back to server for Directus storage (zero-knowledge architecture)
    // Skip for incognito chats (they're not stored on the server)
    if (!isIncognitoChat) {
      try {
        console.debug(
          "[ChatSyncService:AI] Sending completed background AI response to server for encrypted Directus storage:",
          {
            messageId: aiMessage.message_id,
            chatId: aiMessage.chat_id,
            contentLength: aiMessage.content?.length || 0,
          },
        );
        await serviceInstance.sendCompletedAIResponse(aiMessage);
      } catch (error) {
        console.error(
          "[ChatSyncService:AI] Error sending completed background AI response to server:",
          error,
        );
      }
    } else {
      console.debug(
        "[ChatSyncService:AI] Skipping server storage for incognito chat - not persisted on server",
      );
    }
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] Error handling background AI response for chat ${payload.chat_id}:`,
      error,
    );
  }
}

export async function handleAITypingStartedImpl( // Changed to async
  serviceInstance: ChatSynchronizationService,
  payload: AITypingStartedPayload,
): Promise<void> {
  // Added Promise<void>
  const safePayloadForLog = payload.encrypted_chat_key
    ? { ...payload, encrypted_chat_key: "[redacted]" }
    : payload;
  console.debug("[ChatSyncService:AI] Received 'ai_typing_started':", safePayloadForLog);

  // Update aiTypingStore first
  aiTypingStore.setTyping(
    payload.chat_id,
    payload.user_message_id,
    payload.message_id,
    payload.category,
    payload.model_name,
    payload.provider_name,
    payload.server_region,
  );

  // Every device learns the running task here: a device other than the sender
  // never gets ai_task_initiated, and a resumed turn (async skill or Project
  // file job continuation) runs as a new task. Without this the turn shows no
  // stop button and its final is ignored as stale, so typing never clears.
  const runningTaskId = payload.task_id || payload.message_id;
  if (runningTaskId) {
    serviceInstance.activeAITasks.set(payload.chat_id, {
      taskId: runningTaskId,
      userMessageId: payload.user_message_id,
    });
  }

  // DUAL-PHASE ARCHITECTURE: Always send encrypted user message storage
  // For NEW chats (with icon_names): Also handle metadata encryption
  // For FOLLOW-UPS (no icon_names): Only send encrypted user message

  try {
    // Get the current chat (check incognito service first)
    let chat: Chat | null = null;
    let isIncognitoChat = false;

    const { incognitoChatService } = await import("./incognitoChatService");
    try {
      chat = await incognitoChatService.getChat(payload.chat_id);
      if (chat) {
        isIncognitoChat = true;
      }
    } catch {
      // Not an incognito chat, continue to check IndexedDB
    }

    if (!chat) {
      chat = await chatDB.getChat(payload.chat_id);
    }

    if (!chat) {
      console.warn(
        `[ChatSyncService:AI] Chat ${payload.chat_id} not found for processing — queuing ai_typing_started until new_chat_message creates the shell (OPE-360)`,
      );
      // CRITICAL: Still dispatch the typing event so the UI transitions to the typing phase
      // with model/provider info even if the chat isn't found in local storage yet
      serviceInstance.dispatchEvent(
        new CustomEvent("aiTypingStarted", { detail: payload }),
      );
      // OPE-360: Queue the payload so the new_chat_message handler can replay it
      // once the chat shell exists. Previously we dropped the payload here, which
      // meant the secondary device's sidebar stayed on "Processing..." forever
      // because encrypted_title/encrypted_icon/encrypted_category were never saved.
      _pendingTypingStarted.set(payload.chat_id, payload);
      const existingTimer = _pendingTypingStartedTimers.get(payload.chat_id);
      if (existingTimer) clearTimeout(existingTimer);
      _pendingTypingStartedTimers.set(
        payload.chat_id,
        setTimeout(() => {
          if (_pendingTypingStarted.delete(payload.chat_id)) {
            console.warn(
              `[ChatSyncService:AI] OPE-360: Dropping queued ai_typing_started for chat ${payload.chat_id} after ${PENDING_TYPING_STARTED_TTL_MS}ms — new_chat_message never arrived`,
            );
          }
          _pendingTypingStartedTimers.delete(payload.chat_id);
        }, PENDING_TYPING_STARTED_TTL_MS),
      );
      return;
    }

    // For incognito chats, skip server-side post-processing (no encryption pipeline),
    // but still apply the plaintext metadata (title, category, icon) from the payload
    // so the chat header can be shown immediately after the first message.
    if (isIncognitoChat) {
      console.debug(
        `[ChatSyncService:AI] Incognito chat ${payload.chat_id}: applying plaintext metadata and dispatching aiTypingStarted`,
      );

      // Apply plaintext title/category/icon from the ai_typing_started payload.
      // For new incognito chats the server sends these fields so the UI can display
      // the header without any encryption round-trip.
      const hasMetadata =
        payload.category && (payload.icon_names?.length ?? 0) > 0;

      if (hasMetadata) {
        const metaUpdates: Partial<import("../types/chat").Chat> = {
          category: payload.category,
          icon: payload.icon_names?.[0] ?? null,
          ...(payload.title ? { title: payload.title } : {}),
        };

        // Persist to sessionStorage and dispatch 'incognitoChatsUpdated'
        await incognitoChatService.updateChat(payload.chat_id, metaUpdates);

        // Dispatch a chatUpdated event with metadata_updated type so ActiveChat's
        // handleChatUpdated can pick up the plaintext fields and reveal the header.
        const updatedChat = await incognitoChatService.getChat(payload.chat_id);
        if (updatedChat) {
          serviceInstance.dispatchEvent(
            new CustomEvent("chatUpdated", {
              detail: {
                chat_id: payload.chat_id,
                chat: updatedChat,
                type: "metadata_updated",
              },
            }),
          );
        }
      }

      // CRITICAL: Still dispatch the typing event so the UI transitions to the typing phase
      serviceInstance.dispatchEvent(
        new CustomEvent("aiTypingStarted", { detail: payload }),
      );
      return;
    }

    // CRITICAL: Skip user message persistence for continuation tasks (after app settings/memories confirmation)
    // The user message was already persisted during the initial ai_typing_started event before the pause.
    // Re-persisting would create a duplicate message in Directus.
    if (payload.is_continuation) {
      console.info(
        `[ChatSyncService:AI] Skipping user message persistence for CONTINUATION task in chat ${payload.chat_id} - message already persisted before app settings/memories pause`,
      );
      // Still dispatch the typing event for UI updates
      serviceInstance.dispatchEvent(
        new CustomEvent("aiTypingStarted", { detail: payload }),
      );
      return;
    }

    // A stopped first send restored its text as a draft: the late generated
    // title/category/icon of that turn must not land on the message-less chat.
    const isNewChat = payload.icon_names && payload.icon_names.length > 0 &&
      !isFirstSendStopped(payload.chat_id);

    if (isNewChat) {
      console.info(
        `[ChatSyncService:AI] DUAL-PHASE: Processing metadata encryption for NEW CHAT ${payload.chat_id}:`,
        {
          hasTitle: !!payload.title,
          category: payload.category,
          iconNames: payload.icon_names,
        },
      );
    } else {
      console.info(
        `[ChatSyncService:AI] DUAL-PHASE: Processing FOLLOW-UP message for chat ${payload.chat_id} (no metadata update)`,
      );
    }

    // ONLY for new chats: Update local chat with encrypted metadata
    if (isNewChat) {
      // Encrypt title, icon, and category with chat-specific key for local storage
      let encryptedTitle: string | null = null;
      let encryptedIcon: string | null = null;
      let encryptedCategory: string | null = null;

      // CROSS-DEVICE FIX: If the payload carries an encrypted_chat_key (added by
      // ask_skill_task.py for secondary devices), decrypt and cache it BEFORE
      // falling back to getOrGenerateChatKey(). Without this, secondary devices
      // generate a random wrong key and all subsequent encryption/decryption fails.
      const payloadEncryptedChatKey = payload.encrypted_chat_key;
      // KEYS-04: getKeySync acceptable here -- guard prevents redundant key decryption (key establishment, not content decrypt)
      if (
        payloadEncryptedChatKey &&
        !chatKeyManager.getKeySync(payload.chat_id)
      ) {
        try {
          // Use receiveKeyFromServer() so server key wins over stale bulk_init keys
          const decryptedKey = await chatKeyManager.receiveKeyFromServer(
            payload.chat_id,
            payloadEncryptedChatKey,
          );
          if (decryptedKey) {
            console.info(
              `[ChatSyncService:AI] Cached chat key from ai_typing_started for chat ${payload.chat_id}`,
            );
          }
        } catch (keyErr) {
          console.error(
            `[ChatSyncService:AI] Failed to decrypt chat key from ai_typing_started for chat ${payload.chat_id}:`,
            keyErr,
          );
        }
      }

      // KEYS-04: getKeySync acceptable here -- secondary device skip pattern with delayed retry.
      // This is an encrypt path for new chat metadata. If key unavailable, we correctly
      // skip and let the originating device handle it. The delayed retry uses getKeySync
      // as a simple poll check which is acceptable (not a decrypt-error path).
      //
      // CRITICAL: NEVER generate a new key here. This handler runs on ALL connected
      // devices, including secondary ones that did NOT create this chat. Generating a
      // key on a secondary device produces a DIFFERENT key than the originator, causing
      // half the messages to be encrypted with key A and half with key B — making both
      // unreadable on the other device. See docs/architecture/zero-knowledge-storage.md.
      let chatKey = chatKeyManager.getKeySync(payload.chat_id);
      if (!chatKey) {
        chatKey = await chatKeyManager.getKey(payload.chat_id);
      }
      if (!chatKey) {
        console.warn(
          `[ChatSyncService:AI] No chat key available for ${payload.chat_id} in ai_typing_started — ` +
            `this is a secondary device that has not yet received the key. ` +
            `Skipping metadata encryption; the originating device will handle it.`,
        );
        // Do NOT call flushPendingMessagesForChat here — the key hasn't been set yet,
        // so saveMessage → encryptMessageFields would throw. The flush will happen
        // when the key arrives via encrypted_chat_metadata broadcast (handleEncryptedChatMetadataImpl)
        // or from a new_chat_message event that carries the key.
        //
        // As a safety net, schedule a delayed retry: the encrypted_chat_metadata broadcast
        // typically arrives within 1-3 seconds. If the key has been cached by then, flush.
        // KEYS-04: getKeySync acceptable in retry -- simple poll check, not a decrypt-error path
        const chatIdForRetry = payload.chat_id;
        setTimeout(async () => {
          try {
            const retryKey = chatKeyManager.getKeySync(chatIdForRetry);
            if (retryKey) {
              console.info(
                `[ChatSyncService:AI] Delayed retry: key now available for ${chatIdForRetry}, flushing pending messages`,
              );
              await flushPendingMessagesForChat(chatIdForRetry);
              await flushPendingSystemMessagesForChat(chatIdForRetry);
              await flushPendingFinalizedEmbedsForChat(
                serviceInstance,
                chatIdForRetry,
              );
            } else {
              console.debug(
                `[ChatSyncService:AI] Delayed retry: key still not available for ${chatIdForRetry} — will arrive via encrypted_chat_metadata broadcast`,
              );
            }
          } catch (e) {
            console.error(
              `[ChatSyncService:AI] Delayed retry flush failed for ${chatIdForRetry}:`, e,
            );
          }
        }, 3000);
        // Return early — do NOT proceed with metadata encryption or sendEncryptedStoragePackage
        // on a secondary device without the correct key. The originating device handles all of it.
        return;
      }
      if (!chat.encrypted_chat_key && payloadEncryptedChatKey) {
        chat.encrypted_chat_key = payloadEncryptedChatKey;
        await chatDB.updateChat(chat);
        console.info(
          `[ChatSyncService:AI] Hydrated server-provided encrypted chat key for chat ${payload.chat_id} before metadata encryption`,
        );
      }
      if (
        !(await ensureChatKeySafeForWrite(
          payload.chat_id,
          chatKey,
          "ai_typing_started metadata encryption",
        ))
      ) {
        return;
      }
      // Flush regular messages and system messages queued waiting for this key (cross-device sync fix)
      await flushPendingMessagesForChat(payload.chat_id);
      await flushPendingSystemMessagesForChat(payload.chat_id);
      await flushPendingFinalizedEmbedsForChat(serviceInstance, payload.chat_id);
      
      // Encrypt title if payload has one (only for new chats on first message)
      if (payload.title) {
        encryptedTitle = await encryptWithChatKey(payload.title, chatKey);
        if (!encryptedTitle) {
          console.error(
            `[ChatSyncService:AI] Failed to encrypt title for chat ${payload.chat_id}`,
          );
          return;
        }
      }

      // Encrypt icon and category ONLY if payload has icon_names (only for new chats on first message)
      // Server only sends icon_names when chat doesn't have a title yet
      // CRITICAL: Only update icon and category when icon_names is present to avoid overwriting on follow-ups
      if (payload.icon_names && payload.icon_names.length > 0) {
        console.info(
          `[ChatSyncService:AI] Validating ${payload.icon_names.length} icon names for NEW CHAT: ${payload.icon_names.join(", ")}`,
        );

        // Find the first valid Lucide icon name from the list
        let validIconName: string | null = null;
        for (const iconName of payload.icon_names) {
          if (isValidLucideIcon(iconName)) {
            validIconName = iconName;
            console.info(
              `[ChatSyncService:AI] ✅ Found valid icon: ${iconName}`,
            );
            break;
          } else {
            console.warn(
              `[ChatSyncService:AI] ❌ Invalid icon name: ${iconName}, trying next...`,
            );
          }
        }

        // If no valid icon found, use category fallback
        if (!validIconName) {
          validIconName = getFallbackIconForCategory(
            payload.category || "general_knowledge",
          );
          console.info(
            `[ChatSyncService:AI] 🔄 No valid icons found, using category fallback: ${validIconName}`,
          );
        }

        encryptedIcon = await encryptWithChatKey(validIconName, chatKey);
        if (!encryptedIcon) {
          console.error(
            `[ChatSyncService:AI] Failed to encrypt icon for chat ${payload.chat_id}`,
          );
          return;
        }

        // CRITICAL: Only encrypt and update category when icon_names is present (NEW CHAT ONLY)
        // This prevents overwriting category on follow-up messages
        if (payload.category) {
          encryptedCategory = await encryptWithChatKey(
            payload.category,
            chatKey,
          );
          if (!encryptedCategory) {
            console.error(
              `[ChatSyncService:AI] Failed to encrypt category for chat ${payload.chat_id}`,
            );
            return;
          }
          console.info(
            `[ChatSyncService:AI] ✅ Encrypted category for NEW CHAT: ${payload.category}`,
          );
        } else {
          console.warn(
            `[ChatSyncService:AI] ⚠️ icon_names present but no category - using general_knowledge`,
          );
          encryptedCategory = await encryptWithChatKey(
            "general_knowledge",
            chatKey,
          );
        }
      } else {
        console.debug(
          `[ChatSyncService:AI] No icon_names in payload - chat already has icon/category (follow-up message). NOT updating icon or category.`,
        );
      }

      // Update local chat with encrypted metadata
      try {
        const chatToUpdate = await chatDB.getChat(payload.chat_id);
        if (chatToUpdate) {
          console.info(`[ChatSyncService:AI] ✅ Chat loaded for update:`, {
            chatId: payload.chat_id,
            currentTitleV: chatToUpdate.title_v,
            hasEncryptedIcon: !!chatToUpdate.encrypted_icon,
            hasEncryptedCategory: !!chatToUpdate.encrypted_category,
          });

          // Update chat with encrypted title
          if (encryptedTitle) {
            chatToUpdate.encrypted_title = encryptedTitle;
            chatToUpdate.title_v = (chatToUpdate.title_v || 0) + 1; // Frontend increments title_v
            console.info(
              `[ChatSyncService:AI] ✅ SET encrypted_title, version: ${chatToUpdate.title_v}`,
            );
          }

          // Update chat with encrypted icon (ONLY if encryptedIcon is set - i.e., new chat)
          if (encryptedIcon) {
            chatToUpdate.encrypted_icon = encryptedIcon;
            console.info(
              `[ChatSyncService:AI] ✅ SET encrypted_icon (NEW CHAT):`,
              encryptedIcon.substring(0, 30) + "...",
            );
          } else {
            console.debug(
              `[ChatSyncService:AI] No encrypted_icon to set (follow-up message - preserving existing icon)`,
            );
          }

          // Update chat with encrypted category (ONLY if encryptedCategory is set - i.e., new chat)
          if (encryptedCategory) {
            chatToUpdate.encrypted_category = encryptedCategory;
            console.info(
              `[ChatSyncService:AI] ✅ SET encrypted_category (NEW CHAT):`,
              encryptedCategory.substring(0, 30) + "...",
            );
          } else {
            console.debug(
              `[ChatSyncService:AI] No encrypted_category to set (follow-up message - preserving existing category)`,
            );
          }

          if (!chatToUpdate.encrypted_chat_key && payloadEncryptedChatKey) {
            chatToUpdate.encrypted_chat_key = payloadEncryptedChatKey;
            console.info(
              `[ChatSyncService:AI] Stored server-provided encrypted chat key for chat ${payload.chat_id}`,
            );
          } else if (chatToUpdate.encrypted_chat_key) {
            console.debug(
              `[ChatSyncService:AI] Preserving existing encrypted chat key wrapper for chat ${payload.chat_id}`,
            );
          } else {
            console.warn(
              `[ChatSyncService:AI] No encrypted_chat_key wrapper available for chat ${payload.chat_id}; ` +
                `skipping key storage to avoid creating a non-canonical wrapper`,
            );
          }

          // Update timestamps
          chatToUpdate.updated_at = Math.floor(Date.now() / 1000);

          console.info(
            `[ChatSyncService:AI] 🔵 BEFORE updateChat - Chat object has:`,
            {
              chatId: chatToUpdate.chat_id,
              hasEncryptedTitle: !!chatToUpdate.encrypted_title,
              hasEncryptedIcon: !!chatToUpdate.encrypted_icon,
              hasEncryptedCategory: !!chatToUpdate.encrypted_category,
              encryptedIconPreview:
                chatToUpdate.encrypted_icon?.substring(0, 20) || "null",
              encryptedCategoryPreview:
                chatToUpdate.encrypted_category?.substring(0, 20) || "null",
            },
          );

          // CRITICAL: Clear waiting_for_metadata flag now that all metadata is ready
          // This transitions the chat from "waiting" state to regular display with full metadata
          if (chatToUpdate.waiting_for_metadata) {
            console.info(
              `[ChatSyncService:AI] 🔄 BEFORE clearing waiting_for_metadata flag:`,
              {
                chatId: chatToUpdate.chat_id,
                waiting_for_metadata: chatToUpdate.waiting_for_metadata,
                hasTitle: !!chatToUpdate.encrypted_title,
                hasIcon: !!chatToUpdate.encrypted_icon,
                hasCategory: !!chatToUpdate.encrypted_category,
              },
            );
            chatToUpdate.waiting_for_metadata = false;
            console.info(
              `[ChatSyncService:AI] ✅ AFTER clearing waiting_for_metadata flag - chat ready for regular display:`,
              {
                chatId: chatToUpdate.chat_id,
                waiting_for_metadata: chatToUpdate.waiting_for_metadata,
              },
            );
          }
          // Also clear deprecated processing_metadata for backwards compatibility
          if (chatToUpdate.processing_metadata) {
            chatToUpdate.processing_metadata = false;
          }

          await chatDB.updateChat(chatToUpdate);

          console.info(
            `[ChatSyncService:AI] ✅ Local chat ${payload.chat_id} updated with encrypted title, icon, category and chat key`,
          );

          // Verify the save by reading back
          const verifyChat = await chatDB.getChat(payload.chat_id);
          console.info(
            `[ChatSyncService:AI] 🔍 VERIFICATION - Chat after save:`,
            {
              chatId: payload.chat_id,
              hasEncryptedTitle: !!verifyChat?.encrypted_title,
              hasEncryptedIcon: !!verifyChat?.encrypted_icon,
              hasEncryptedCategory: !!verifyChat?.encrypted_category,
              encryptedIconPreview:
                verifyChat?.encrypted_icon?.substring(0, 20) || "null",
              encryptedCategoryPreview:
                verifyChat?.encrypted_category?.substring(0, 20) || "null",
              processing_metadata: verifyChat?.processing_metadata,
              processing_metadata_type: typeof verifyChat?.processing_metadata,
            },
          );

          // CRITICAL: Invalidate chatListCache directly so stale data is cleared
          // even when the sidebar (Chats.svelte) is closed/unmounted (e.g., on mobile).
          // Without this, the sidebar would show "Sending..." from the cached lastMessage
          // because the localChatListChanged event handler only runs when the sidebar is mounted.
          chatListCache.invalidateLastMessage(payload.chat_id);
          chatMetadataCache.invalidateChat(payload.chat_id);
          chatListCache.upsertChat(chatToUpdate);
          console.info(
            `[ChatSyncService:AI] 🗑️ Invalidated chatListCache/chatMetadataCache for chat ${payload.chat_id} (works even when sidebar is closed)`,
          );

          // CRITICAL: Dispatch localChatListChanged event to trigger immediate UI update
          // This ensures the chat appears in the sidebar now that processing_metadata is cleared
          window.dispatchEvent(
            new CustomEvent("localChatListChanged", {
              detail: { chat_id: payload.chat_id },
            }),
          );
          console.info(
            `[ChatSyncService:AI] 📢 Dispatched localChatListChanged event to show chat in sidebar`,
          );

          serviceInstance.dispatchEvent(
            new CustomEvent("chatUpdated", {
              detail: {
                chat_id: payload.chat_id,
                type: "title_updated",
                chat: chatToUpdate,
              },
            }),
          );
        } else {
          console.error(
            `[ChatSyncService:AI] Chat ${payload.chat_id} not found for title update`,
          );
          return;
        }
      } catch (error) {
        console.error(
          `[ChatSyncService:AI] Error updating local chat ${payload.chat_id}:`,
          error,
        );
        return;
      }
    } // END if (isNewChat) - metadata encryption block

    // ALWAYS send encrypted storage package (for both NEW chats and FOLLOW-UPS)
    const { sendEncryptedStoragePackage } =
      await import("./chatSyncServiceSenders");

    // Get the user's pending message (the one being processed)
    // CRITICAL: Use user_message_id from payload if available (most reliable)
    let userMessage: Message | null = null;

    if (payload.user_message_id) {
      // Try to get the specific message by ID first (most reliable)
      userMessage = await chatDB.getMessage(payload.user_message_id);
      if (!userMessage) {
        console.warn(
          `[ChatSyncService:AI] Message ${payload.user_message_id} not found by ID, falling back to latest user message`,
        );
      }
    }

    // Fallback: Get latest user message if ID lookup failed
    if (!userMessage) {
      const messages = await chatDB.getMessagesForChat(payload.chat_id);
      userMessage =
        messages
          .filter((m) => m.role === "user")
          .sort((a, b) => b.created_at - a.created_at)[0] || null;
    }

    if (!userMessage) {
      const chatForMissingUserMessage = await chatDB.getChat(payload.chat_id);
      if (chatForMissingUserMessage?.is_sub_chat) {
        console.warn(
          `[ChatSyncService:AI] No local user message found for sub-chat ${payload.chat_id}; skipping encrypted user-message storage package`,
        );
        return;
      }

      console.error(
        `[ChatSyncService:AI] No user message found for chat ${payload.chat_id} to encrypt`,
      );
      return;
    }

    // CRITICAL: Validate that message has content (should be decrypted by getMessagesForChat)
    if (!userMessage.content && !userMessage.encrypted_content) {
      console.error(
        `[ChatSyncService:AI] ❌ User message ${userMessage.message_id} has neither content nor encrypted_content! Cannot send to server.`,
      );
      return;
    }

    // CRITICAL: If content is missing but encrypted_content exists, decrypt it now
    // KEYS-04: converted from getKeySync to withKey for key-before-content guarantee
    if (!userMessage.content && userMessage.encrypted_content) {
      console.warn(
        `[ChatSyncService:AI] Message ${userMessage.message_id} missing content field, decrypting from encrypted_content`,
      );
      try {
        let decryptSuccess = false;
        await chatKeyManager.withKey(
          payload.chat_id,
          "decrypt-ai-message-content",
          async (chatKey) => {
                        const decrypted = await decryptWithChatKey(
              userMessage.encrypted_content!,
              chatKey,
            );
            if (decrypted) {
              userMessage.content = decrypted;
              decryptSuccess = true;
              console.info(
                `[ChatSyncService:AI] Successfully decrypted content for message ${userMessage.message_id}`,
              );
            } else {
              console.error(
                `[ChatSyncService:AI] Decryption failed for chat ${payload.chat_id}: message ${userMessage.message_id} - decryption returned null`,
              );
            }
          },
        );
        if (!decryptSuccess) {
          return;
        }
      } catch (decryptError) {
        console.error(
          `[ChatSyncService:AI] Failed to decrypt content for message ${userMessage.message_id}:`,
          decryptError,
        );
        return;
      }
    }

    console.debug(
      `[ChatSyncService:AI] User message retrieved for encryption:`,
      {
        messageId: userMessage.message_id,
        hasContent: !!userMessage.content,
        hasEncryptedContent: !!userMessage.encrypted_content,
        contentLength: userMessage.content?.length || 0,
      },
    );

    // Get the updated chat object
    const updatedChat = await chatDB.getChat(payload.chat_id);
    if (!updatedChat) {
      console.error(
        `[ChatSyncService:AI] Updated chat ${payload.chat_id} not found for sending to server`,
      );
      return;
    }

    // Prepare metadata ONLY for new chats
    let validIconName: string | undefined = undefined;
    let categoryForServer: string | undefined = undefined;
    let titleForServer: string | undefined = undefined;

    if (isNewChat) {
      // NEW CHAT ONLY - validate and prepare icon, category, and title for server
      console.info(
        `[ChatSyncService:AI] Server sync - Validating ${payload.icon_names!.length} icon names for NEW CHAT: ${payload.icon_names!.join(", ")}`,
      );

      for (const iconName of payload.icon_names!) {
        if (isValidLucideIcon(iconName)) {
          validIconName = iconName;
          console.info(
            `[ChatSyncService:AI] Server sync - ✅ Found valid icon: ${iconName}`,
          );
          break;
        } else {
          console.warn(
            `[ChatSyncService:AI] Server sync - ❌ Invalid icon name: ${iconName}, trying next...`,
          );
        }
      }
      // If no valid icon found, use category fallback
      if (!validIconName) {
        validIconName = getFallbackIconForCategory(
          payload.category || "general_knowledge",
        );
        console.info(
          `[ChatSyncService:AI] Server sync - 🔄 No valid icons found, using category fallback: ${validIconName}`,
        );
      }

      // Only include category and title for new chats
      categoryForServer = payload.category;
      titleForServer = payload.title;
      console.info(
        `[ChatSyncService:AI] Server sync - Preparing metadata for NEW CHAT: title=${!!titleForServer}, category=${categoryForServer}, icon=${validIconName}`,
      );
    } else {
      console.debug(
        `[ChatSyncService:AI] Server sync - FOLLOW-UP message. NOT sending icon/category/title to server.`,
      );
    }

    // Send encrypted storage package with metadata (for new chats) or just user message (for follow-ups)
    await sendEncryptedStoragePackage(serviceInstance, {
      chat_id: payload.chat_id,
      plaintext_title: titleForServer, // Only set for new chats
      plaintext_category: categoryForServer, // Only set for new chats
      plaintext_icon: validIconName, // Only set for new chats
      user_message: userMessage,
      task_id: payload.task_id,
      updated_chat: updatedChat, // Pass the updated chat object with incremented title_v
      include_encrypted_chat_key: isNewChat,
    });

    if (isNewChat) {
      console.info(
        `[ChatSyncService:AI] DUAL-PHASE: Sent encrypted storage package with metadata for NEW CHAT ${payload.chat_id}`,
      );
    } else {
      console.info(
        `[ChatSyncService:AI] DUAL-PHASE: Sent encrypted storage package for FOLLOW-UP message in chat ${payload.chat_id}`,
      );
    }
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] DUAL-PHASE: Error processing for chat ${payload.chat_id}:`,
      error,
    );
  }

  serviceInstance.dispatchEvent(
    new CustomEvent("aiTypingStarted", { detail: payload }),
  );
}

function endsTurnAsFailed(payload: {
  message_id: string;
  task_id?: string;
  terminal_failure_code?: string;
}): boolean {
  if (payload.terminal_failure_code === "focus_continuation_unavailable") return true;
  return payload.terminal_failure_code === "client_context_unavailable" &&
    payload.task_id === payload.message_id;
}

export function handleAITypingEndedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    chat_id: string;
    message_id: string;
    task_id?: string;
    terminal_failure_code?: string;
  },
): void {
  console.debug("[ChatSyncService:AI] Received 'ai_typing_ended':", payload);
  if (finishIndependentReplyView(serviceInstance, payload.task_id || payload.message_id, "failed", undefined, payload.chat_id)) return;
  aiTypingStore.clearTyping(payload.chat_id, payload.message_id);
  if (endsTurnAsFailed(payload)) {
    const taskInfo = serviceInstance.activeAITasks.get(payload.chat_id);
    // A focus-mode continuation runs as its own task, so its id differs from
    // the user message id and may differ from the tracked task id; match the
    // tracked task by either id for that code.
    const matchesTask = payload.terminal_failure_code === "focus_continuation_unavailable"
      ? taskInfo?.taskId === payload.task_id || taskInfo?.userMessageId === payload.message_id
      : taskInfo?.taskId === payload.task_id;
    if (taskInfo && matchesTask) {
      serviceInstance.activeAITasks.delete(payload.chat_id);
      serviceInstance.dispatchEvent(new CustomEvent("aiTaskEnded", {
        detail: {
          chatId: payload.chat_id,
          taskId: taskInfo.taskId,
          userMessageId: taskInfo.userMessageId,
          status: "failed",
        },
      }));
    }
  }
  serviceInstance.dispatchEvent(
    new CustomEvent("aiTypingEnded", { detail: payload }),
  );
}

export async function handleAIMessageReadyImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AIMessageReadyPayload,
): Promise<void> {
  console.debug("[ChatSyncService:AI] Received 'ai_message_ready':", payload);
  serviceInstance.dispatchEvent(
    new CustomEvent("aiMessageCompletedOnServer", { detail: payload }),
  );
  if (finishIndependentReplyView(serviceInstance, payload.message_id, "completed", undefined, payload.chat_id)) return;
  const taskInfo = serviceInstance.activeAITasks.get(payload.chat_id);
  if (taskInfo && taskInfo.taskId === payload.message_id) {
    serviceInstance.activeAITasks.delete(payload.chat_id);
    serviceInstance.dispatchEvent(
      new CustomEvent("aiTaskEnded", {
        detail: {
          chatId: payload.chat_id,
          taskId: payload.message_id,
          userMessageId: taskInfo.userMessageId,
          status: "completed",
        },
      }),
    );
    console.info(
      `[ChatSyncService:AI] AI Task ${payload.message_id} for chat ${payload.chat_id} considered ended due to 'ai_message_ready'.`,
    );

    // NOTE: Background chat notifications (unread count + toast) are handled in
    // handleAIBackgroundResponseCompletedImpl, which fires on the 'ai_background_response_completed'
    // WebSocket event. That handler has access to the full AI response content for the preview.
    // This handler ('ai_message_ready') is kept for forward-compatibility but does not
    // duplicate the notification logic to avoid double notifications.
  }
}

export async function handleAITaskCancelRequestedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: AITaskCancelRequestedPayload,
): Promise<void> {
  console.info(
    "[ChatSyncService:AI] Received 'ai_task_cancel_requested' acknowledgement:",
    payload,
  );
  serviceInstance.dispatchEvent(
    new CustomEvent("aiTaskCancellationAcknowledged", { detail: payload }),
  );

  if (payload.status === "revocation_sent" &&
      finishIndependentReplyView(serviceInstance, payload.task_id, "cancellation_requested")) return;

  // Clear activeAITasks for all statuses when cancellation is acknowledged
  // This ensures the frontend state matches the backend state
  const chatIdsToClear: string[] = [];
  serviceInstance.activeAITasks.forEach(
    (value: { taskId: string }, key: string) => {
      if (value.taskId === payload.task_id) {
        chatIdsToClear.push(key);
      }
    },
  );
  // Cancel all processing embeds for affected chats and dispatch UI updates
  // This is done BEFORE dispatching aiTaskEnded so the embed UI updates immediately
  for (const chatId of chatIdsToClear) {
    try {
      const { embedStore } = await import("./embedStore");
      const cancelledEmbedIds = embedStore.cancelProcessingEmbeds(chatId);

      // Dispatch embedUpdated events for each cancelled embed so UnifiedEmbedPreview updates
      for (const embedId of cancelledEmbedIds) {
        serviceInstance.dispatchEvent(
          new CustomEvent("embedUpdated", {
            detail: {
              embed_id: embedId,
              chat_id: chatId,
              status: "cancelled",
            },
          }),
        );
      }

      if (cancelledEmbedIds.length > 0) {
        console.info(
          `[ChatSyncService:AI] Cancelled ${cancelledEmbedIds.length} processing embed(s) for chat ${chatId} due to task cancellation`,
        );
      }
    } catch (err) {
      console.warn(
        `[ChatSyncService:AI] Failed to cancel processing embeds for chat ${chatId}:`,
        err,
      );
    }
  }

  chatIdsToClear.forEach((chatId) => {
    const taskInfo = serviceInstance.activeAITasks.get(chatId);
    serviceInstance.activeAITasks.delete(chatId);
    // Clear typing status for this cancelled task
    // Use clearTypingForChat since we only have task_id, not message_id
    // (message_id is what setTyping stores as aiMessageId)
    aiTypingStore.clearTypingForChat(chatId);
    serviceInstance.dispatchEvent(
      new CustomEvent("aiTaskEnded", {
        detail: {
          chatId: chatId,
          taskId: payload.task_id,
          userMessageId: taskInfo?.userMessageId,
          status:
            payload.status === "revocation_sent" ? "cancelled" : payload.status,
        },
      }),
    );
    console.info(
      `[ChatSyncService:AI] AI Task ${payload.task_id} for chat ${chatId} cleared due to cancel ack status: ${payload.status}.`,
    );
  });
}

/**
 * Handle message queued notification from server.
 * This occurs when a user sends a message while an AI task is still processing.
 * The message is queued and will be processed after the current task completes.
 *
 * The message should be displayed in MessageInput.svelte, not as a notification.
 */
export interface QueuedMessageEvent {
  chat_id: string;
  user_message_id: string;
  active_task_id?: string | null;
  queue_mode: "follow_up" | "steer";
  queue_revision: number;
  message?: string;
}

export interface QueuedMessageUpdatedEvent {
  chat_id: string;
  message_id: string;
  queue_mode: "follow_up" | "steer";
  queue_revision: number;
  encrypted_content?: string;
  encrypted_pii_mappings?: string | null;
  messages_v?: number;
  client_request_id?: string;
}

const pendingQueuedRevisions = new Map<string, { payload: QueuedMessageUpdatedEvent; at: number }>();
const pendingPausedHandoffs = new Map<string, { payload: QueuedHandoffPausedEvent; at: number }>();

export interface QueuedHandoffPausedEvent {
  chat_id: string;
  message_id?: string;
  reason_code?: string;
  retryable?: boolean;
}

export function clearPendingQueuedRevisionsImpl(): void {
  pendingQueuedRevisions.clear();
  pendingPausedHandoffs.clear();
  clearQueuedProcessing();
}

async function applyQueuedEvent(
  serviceInstance: ChatSynchronizationService,
  payload: QueuedMessageUpdatedEvent,
): Promise<void> {
  if (!payload.chat_id || !payload.message_id ||
      !["follow_up", "steer"].includes(payload.queue_mode) ||
      !Number.isSafeInteger(payload.queue_revision) || payload.queue_revision < 1) return;
  if (hasQueuedProcessing(payload.chat_id, payload.message_id)) return;
  pendingPausedHandoffs.delete(payload.message_id);
  if ((await incognitoChatService.getChat(payload.chat_id))?.is_incognito) {
    const changed = await incognitoChatService.updateMessage(payload.chat_id, payload.message_id, (row) => {
      if (row.role !== "user" || row.queue_dispatch_status === "processing" ||
          row.queue_dispatch_status === "paused") return null;
      const previous = row.queue_revision ?? 0;
      if (payload.queue_revision > previous + 1 || previous > payload.queue_revision) return null;
      if (previous === payload.queue_revision && row.status === "queued" && row.queue_mode === payload.queue_mode) return null;
      return { ...row, status: "queued", queue_revision: payload.queue_revision,
        queue_mode: payload.queue_mode, queue_dispatch_status: "queued",
        queue_dispatch_mode: payload.queue_mode };
    });
    if (changed) serviceInstance.dispatchEvent(new CustomEvent("messageStatusChanged", {
      detail: { chatId: payload.chat_id, messageId: payload.message_id, status: "queued" },
    }));
    return;
  }
  const current = await chatDB.getMessage(payload.message_id).catch(() => null);
  if (current && current.chat_id === payload.chat_id &&
      payload.queue_revision > (current.queue_revision ?? 0) + 1 &&
      !payload.encrypted_content) {
    // A mode-only event cannot prove what a missed content edit contained.
    await serviceInstance.requestChatContentBatch_FOR_HANDLERS_ONLY([payload.chat_id]);
    return;
  }
  const changed = await chatDB.applyQueuedMessageRevision(
    payload.chat_id, payload.message_id, payload.queue_revision,
    payload.queue_mode, payload.encrypted_content, payload.encrypted_pii_mappings,
  );
  if (!changed) {
    // A cross-device broadcast can arrive before its encrypted row is stored.
    if (!await chatDB.getMessage(payload.message_id).catch(() => null)) {
      for (const [id, item] of pendingQueuedRevisions) {
        if (Date.now() - item.at > 300_000) pendingQueuedRevisions.delete(id);
      }
      if (pendingQueuedRevisions.size >= 100) pendingQueuedRevisions.delete(pendingQueuedRevisions.keys().next().value!);
      pendingQueuedRevisions.set(payload.message_id, { payload, at: Date.now() });
    }
    return;
  }
  if (Number.isSafeInteger(payload.messages_v) && (payload.messages_v ?? 0) > 0) {
    const chat = await chatDB.getChat(payload.chat_id);
    if (chat && (chat.messages_v ?? 0) < payload.messages_v!) {
      chat.messages_v = payload.messages_v!;
      await chatDB.updateChat(chat);
    }
  }
  chatListCache.invalidateLastMessage(payload.chat_id);
  serviceInstance.dispatchEvent(new CustomEvent("messageStatusChanged", {
    detail: { chatId: payload.chat_id, messageId: payload.message_id, status: "queued" },
  }));
}

export async function flushPendingQueuedMessageImpl(
  serviceInstance: ChatSynchronizationService,
  messageId: string,
): Promise<void> {
  const pending = pendingQueuedRevisions.get(messageId);
  if (pending) {
    pendingQueuedRevisions.delete(messageId);
    if (Date.now() - pending.at <= 300_000) await applyQueuedEvent(serviceInstance, pending.payload);
  }
  const paused = pendingPausedHandoffs.get(messageId);
  if (paused) {
    pendingPausedHandoffs.delete(messageId);
    if (Date.now() - paused.at <= 300_000) await handleQueuedHandoffPausedImpl(serviceInstance, paused.payload);
  }
}

export async function handleQueuedHandoffPausedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: QueuedHandoffPausedEvent,
): Promise<void> {
  if (!payload.chat_id) return;
  if (payload.message_id) {
    // The exact failed turn's paused receipt overrides its prior started fence.
    clearQueuedProcessingForMessage(payload.chat_id, payload.message_id);
    pendingQueuedRevisions.delete(payload.message_id);
  }
  if ((await incognitoChatService.getChat(payload.chat_id))?.is_incognito) {
    if (payload.message_id) {
      const changed = await incognitoChatService.updateMessage(payload.chat_id, payload.message_id, (row) => {
        if (row.role !== "user") return null;
        return { ...row, status: "synced", queue_revision: undefined, queue_mode: undefined,
          queue_dispatch_status: "paused", queue_dispatch_mode: undefined };
      });
      if (changed) serviceInstance.dispatchEvent(new CustomEvent("messageStatusChanged", {
        detail: { chatId: payload.chat_id, messageId: payload.message_id, status: "synced" },
      }));
    }
    serviceInstance.dispatchEvent(new CustomEvent("queuedHandoffPaused", { detail: payload }));
    return;
  }
  if (payload.message_id) {
    const row = await chatDB.getMessage(payload.message_id).catch(() => null);
    if (row?.chat_id === payload.chat_id && row.role === "user") {
      await chatDB.updateMessageRawFields(payload.message_id, {
        status: "synced", queue_revision: undefined, queue_mode: undefined,
        queue_dispatch_status: "paused", queue_dispatch_mode: undefined,
      });
      serviceInstance.dispatchEvent(new CustomEvent("messageStatusChanged", {
        detail: { chatId: payload.chat_id, messageId: payload.message_id, status: "synced" },
      }));
    } else if (!row) {
      if (pendingPausedHandoffs.size >= 100) pendingPausedHandoffs.delete(pendingPausedHandoffs.keys().next().value!);
      pendingPausedHandoffs.set(payload.message_id, { payload, at: Date.now() });
    }
  }
  serviceInstance.dispatchEvent(new CustomEvent("queuedHandoffPaused", { detail: payload }));
}

export async function handleMessageQueuedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: QueuedMessageEvent,
): Promise<void> {
  if (hasQueuedProcessing(payload.chat_id, payload.user_message_id)) return;
  const incognito = Boolean((await incognitoChatService.getChat(payload.chat_id))?.is_incognito);
  const current = incognito
    ? (await incognitoChatService.getMessagesForChat(payload.chat_id))
        .find((row) => row.message_id === payload.user_message_id)
    : await chatDB.getMessage(payload.user_message_id).catch(() => null);
  if (current?.queue_dispatch_status === "paused") return;
  console.info(
    `[ChatSyncService:AI] Message ${payload.user_message_id} queued for chat ${payload.chat_id}. Active task: ${payload.active_task_id}`,
  );

  await applyQueuedEvent(serviceInstance, {
    chat_id: payload.chat_id, message_id: payload.user_message_id,
    queue_mode: payload.queue_mode, queue_revision: payload.queue_revision,
  });
  serviceInstance.dispatchEvent(
    new CustomEvent("messageQueued", { detail: payload }),
  );
}

export async function handleQueuedMessageUpdatedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: QueuedMessageUpdatedEvent,
): Promise<void> {
  await applyQueuedEvent(serviceInstance, payload);
  serviceInstance.dispatchEvent(new CustomEvent("queuedMessageUpdated", { detail: payload }));
}

export async function handleQueuedMessageStartedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { chat_id: string; message_id?: string; user_message_id?: string; message_ids?: string[] },
): Promise<void> {
  if (!payload.chat_id) return;
  const ids = payload.message_ids?.length
    ? payload.message_ids : [payload.message_id ?? payload.user_message_id].filter((id): id is string => Boolean(id));
  const isIncognito = Boolean((await incognitoChatService.getChat(payload.chat_id))?.is_incognito);
  for (const messageId of ids) {
    pendingQueuedRevisions.delete(messageId);
    recordQueuedProcessing(payload.chat_id, messageId);
    if (isIncognito) {
      const changed = await incognitoChatService.updateMessage(payload.chat_id, messageId, (row) => {
        if (row.role !== "user" || row.queue_dispatch_status === "paused") return null;
        return { ...row, status: "synced", queue_revision: undefined, queue_mode: undefined,
          queue_dispatch_status: "processing", queue_dispatch_mode: undefined };
      });
      if (!changed) {
        const existing = (await incognitoChatService.getMessagesForChat(payload.chat_id))
          .find((row) => row.message_id === messageId);
        if (existing?.queue_dispatch_status === "paused") clearQueuedProcessingForMessage(payload.chat_id, messageId);
      }
      if (changed) {
        serviceInstance.dispatchEvent(new CustomEvent("messageStatusChanged", {
          detail: { chatId: payload.chat_id, messageId, status: "synced" },
        }));
        serviceInstance.dispatchEvent(new CustomEvent("queuedMessageStarted", {
          detail: { chat_id: payload.chat_id, message_id: messageId },
        }));
      }
      continue;
    }
    const row = await chatDB.getMessage(messageId);
    if (row?.queue_dispatch_status === "paused") {
      clearQueuedProcessingForMessage(payload.chat_id, messageId);
      continue;
    }
    if (!row || row.chat_id !== payload.chat_id || row.role !== "user") continue;
    await chatDB.updateMessageRawFields(messageId, {
      status: "synced", queue_revision: undefined, queue_mode: undefined,
      queue_dispatch_status: "processing",
    });
    serviceInstance.dispatchEvent(new CustomEvent("messageStatusChanged", {
      detail: { chatId: payload.chat_id, messageId, status: "synced" },
    }));
    serviceInstance.dispatchEvent(new CustomEvent("queuedMessageStarted", {
      detail: { chat_id: payload.chat_id, message_id: messageId },
    }));
  }
}

export async function handleQueuedMessagesSnapshotImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { chat_id: string; messages: Array<Omit<QueuedMessageUpdatedEvent, "chat_id">>; uncertain?: boolean },
): Promise<void> {
  if (!payload.chat_id || !Array.isArray(payload.messages) || payload.messages.length > 100) return;
  if ((await incognitoChatService.getChat(payload.chat_id))?.is_incognito) return;
  if (payload.uncertain) {
    if (serviceInstance.deferUncertainQueuedSnapshotForActiveSend?.(payload.chat_id)) return;
    await serviceInstance.requestChatContentBatch_FOR_HANDLERS_ONLY([payload.chat_id]);
    return;
  }
  for (const item of payload.messages) {
    if (!item) continue;
    if (!item.message_id) continue;
    await applyQueuedEvent(serviceInstance, { ...item, chat_id: payload.chat_id });
  }
  // A missing Redis entry does not prove task handoff. Directus processing receipts
  // or queued_message_started/steered clear pending rows, including after Redis loss.
}

/**
 * Handle AI response storage confirmation from server
 * This confirms that the encrypted AI response has been stored in Directus
 */
export async function handleAIResponseStorageConfirmedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { chat_id: string; message_id: string; task_id?: string },
): Promise<void> {
  console.info(
    "[ChatSyncService:AI] Received 'ai_response_storage_confirmed':",
    payload,
  );

  // Unmark message as syncing
  serviceInstance.unmarkMessageSyncing(payload.message_id);
  storageFailureImmediateRetryIds.delete(payload.message_id);
  // Legacy ACK task IDs are not preflight turn IDs, and an already_processed
  // ACK can precede persistence. Only the authenticated exact assistant row
  // supplies the durability proof and server version for the reserved user turn.
  const workspace = getWorkspaceCacheIdentity();
  const accountEpoch = getConnectedAccountMutationEpoch();
  const isCurrent = () => workspace === getWorkspaceCacheIdentity() &&
    accountEpoch === getConnectedAccountMutationEpoch();
  const deliveredOn = webSocketService.getConnectionForSend();
  try {
    const assistant = await chatDB.getMessage(payload.message_id);
    if (!isCurrent()) return;
    const chat = await chatDB.getChat(payload.chat_id);
    if (!isCurrent()) return;
    if (workspace !== null && chat && !chat.team_id && assistant?.message_id === payload.message_id &&
        assistant.chat_id === payload.chat_id && assistant.role === "assistant" && assistant.user_message_id) {
      // Keep a recovery entry until durability is proven. A duplicate ACK can
      // arrive while the original server write is still in flight.
      addPendingAIResponse(payload.message_id, payload.chat_id);
      const version = await refreshPersistedAssistantVersion(chat, payload.message_id, assistant.user_message_id);
      if (!isCurrent()) return;
      if (version !== null) {
        const current = await chatDB.getChat(payload.chat_id);
        if (!isCurrent()) return;
        if (!current) return;
        const now = Math.floor(Date.now() / 1000);
        const updated = RUST_SYNC_BUILD
          ? await (await rustRecoveryPolicy()).chatAfterRecoveredReply(current, chat, version, now)
          : chatAfterRecoveredReply(current, chat, version, now);
        await chatDB.updateChat(updated);
        if (!isCurrent()) return;
        // A later call may already have advanced the in-memory projection.
        const cached = chatListCache.getCache()?.find((row) => row.chat_id === payload.chat_id) ?? null;
        chatListCache.upsertChat(RUST_SYNC_BUILD
          ? await (await rustRecoveryPolicy()).chatAfterRecoveredReply(cached, updated, updated.messages_v, now)
          : chatAfterRecoveredReply(cached, updated, updated.messages_v, now));
        completePersonalChatMessage(payload.chat_id, assistant.user_message_id, version);
        removePendingAIResponse(payload.message_id);
        // Live delivery on a still-current connection: the core may let the next
        // send skip reply discovery. A connection change in between voids the proof.
        if (RUST_SYNC_BUILD && workspace !== null && deliveredOn && deliveredOn === webSocketService.getConnectionForSend()) {
          const { markReplySettled } = await import("./rustCore/send/rustReplySettled");
          markReplySettled(payload.chat_id, workspace, updated.messages_v, payload.message_id);
        }
      } else {
        return;
      }
    } else {
      removePendingAIResponse(payload.message_id);
    }
  } catch (error) {
    console.error(`[ChatSyncService:AI] Error verifying stored assistant ${payload.message_id}:`, error);
    return;
  }

  // Dispatch event to notify components that AI response storage is confirmed
  serviceInstance.dispatchEvent(
    new CustomEvent("aiResponseStorageConfirmed", {
      detail: {
        chatId: payload.chat_id,
        messageId: payload.message_id,
        taskId: payload.task_id,
      },
    }),
  );

  console.debug(
    `[ChatSyncService:AI] AI response storage confirmed for message ${payload.message_id} in chat ${payload.chat_id}`,
  );
}

export async function handleAIResponseStorageFailedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { chat_id: string; message_id: string; task_id?: string },
): Promise<void> {
  console.error(
    `[ChatSyncService:AI] Durable storage failed for message ${payload.message_id}; queued server and client retries`,
  );
  serviceInstance.unmarkMessageSyncing(payload.message_id);
  addPendingAIResponse(payload.message_id, payload.chat_id);
  serviceInstance.dispatchEvent(
    new CustomEvent("aiResponseStorageFailed", {
      detail: {
        chatId: payload.chat_id,
        messageId: payload.message_id,
        taskId: payload.task_id,
      },
    }),
  );

  if (storageFailureImmediateRetryIds.has(payload.message_id)) return;
  storageFailureImmediateRetryIds.add(payload.message_id);
  const message = await chatDB.getMessage(payload.message_id);
  if (message) await serviceInstance.sendCompletedAIResponse(message);
}

/**
 * Handles the 'encrypted_metadata_stored' event from the server.
 * This confirms that encrypted chat metadata has been successfully stored on the server.
 */
type AcceptedChatVersions = {
  messages_v?: number;
  title_v?: number;
  metadata_v?: number;
};

async function applyAcceptedChatVersions(
  chatId: string,
  versions?: AcceptedChatVersions,
): Promise<void> {
  if (!versions) return;
  const chat = await chatDB.getChat(chatId);
  if (!chat) return;
  if (versions.messages_v !== undefined) {
    chat.messages_v = Math.max(chat.messages_v || 0, versions.messages_v);
  }
  if (versions.title_v !== undefined) {
    chat.title_v = Math.max(chat.title_v || 0, versions.title_v);
  }
  if (versions.metadata_v !== undefined) {
    chat.metadata_v = Math.max(chat.metadata_v || chat.title_v || 0, versions.metadata_v);
  }
  await chatDB.updateChat(chat);
}

export async function handleEncryptedMetadataStoredImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    chat_id: string;
    message_id: string;
    task_id?: string;
    versions?: AcceptedChatVersions;
  },
): Promise<void> {
  console.debug(
    `[ChatSyncService:AI] Received 'encrypted_metadata_stored':`,
    payload,
  );

  // Unmark message as syncing if message_id is provided
  if (payload.message_id) {
    serviceInstance.unmarkMessageSyncing(payload.message_id);
  }
  await applyAcceptedChatVersions(payload.chat_id, payload.versions);

  console.debug(
    `[ChatSyncService:AI] Encrypted metadata storage confirmed for chat ${payload.chat_id}`,
  );
}

/**
 * Handle post-processing metadata stored confirmation from server.
 * This confirms that encrypted follow-up suggestions, summary, and tags were stored in Directus.
 */
export async function handlePostProcessingMetadataStoredImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    chat_id: string;
    task_id?: string;
    versions?: AcceptedChatVersions;
  },
): Promise<void> {
  console.info(
    `[ChatSyncService:AI] Received 'post_processing_metadata_stored' confirmation for chat ${payload.chat_id}`,
  );
  await applyAcceptedChatVersions(payload.chat_id, payload.versions);
}

/**
 * Handle post-processing completed event from the server.
 * This includes follow-up suggestions, new chat suggestions, summary, tags,
 * and suggested settings/memories entries.
 */
export async function handlePostProcessingCompletedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    chat_id: string;
    task_id: string;
    turn_id?: string;
    user_message_id?: string;
    follow_up_request_suggestions: string[];
    new_chat_request_suggestions: string[];
    chat_summary: string;
    share_cta_text?: string | null;
    chat_tags: string[];
    harmful_response: number;
    top_recommended_apps_for_user?: string[]; // Optional: Top 5 recommended app IDs
    recommendations?: ChatRecommendation[]; // Optional: memory/workflow recommendations (plan chat-recommendations)
    updated_chat_title?: string; // OPE-265: New title if conversation drifted from original topic
    source_title_v?: number | null;
    source_metadata_v?: number | null;
    task_proposals?: Array<{
      title: string;
      description?: string | null;
      status?: "backlog" | "todo" | "in_progress" | "blocked" | "done";
      assignee_type?: "user" | "openmates";
    }>;
    /** "✅ summary" line for the in-app chat notice (absent when the model gave none). */
    notification_headline?: string;
    task_update_proposals?: Array<{
      task_id: string;
      title?: string | null;
      description?: string | null;
      status?: "backlog" | "todo" | "in_progress" | "blocked" | "done" | null;
      assignee_type?: "user" | "openmates" | null;
    }>;
  },
): Promise<void> {
  console.info(
    `[ChatSyncService:AI] Received 'post_processing_completed' for chat ${payload.chat_id}`,
  );

  const ownerScope = getWorkspaceCacheIdentity();
  const ownerEpoch = getWorkspaceCacheEpoch();
  const ownerIsCurrent = () => ownerEpoch === getWorkspaceCacheEpoch() && ownerScope === getWorkspaceCacheIdentity();
  let latestUserMatches = true;
  const turnIsCurrent = () => latestUserMatches
    && isChatMetadataTurnCurrent(payload.chat_id, payload.task_id, payload.user_message_id)
    && (!serviceInstance.activeAITasks?.get(payload.chat_id)
      || serviceInstance.activeAITasks.get(payload.chat_id)?.taskId === payload.task_id);
  const versionedTitle = typeof payload.source_title_v === "number" && Number.isFinite(payload.source_title_v);
  const versionedSummary = typeof payload.source_metadata_v === "number" && Number.isFinite(payload.source_metadata_v);
  // Headers belong to the chat. An older turn may still supply a version-bound
  // header; follow-ups and composer suggestions belong only to its latest turn.
  const isCurrent = () => ownerIsCurrent() && (turnIsCurrent()
    || Boolean((payload.updated_chat_title && versionedTitle) || (payload.chat_summary && versionedSummary)));
  if (!isCurrent()) return;
  try {
    // Capture encrypted values for syncing back to Directus
    let encryptedFollowUpSuggestions: string | null = null;
    let encryptedNewChatSuggestions: string[] = [];
    let encryptedChatSummary: string | null = null;
    let encryptedShareCtaText: string | null = null;
    let encryptedChatTags: string | null = null;
    let encryptedTopRecommendedApps: string | null = null;
    let encryptedRecommendations: string | null = null;
    let recommendationsState: ChatRecommendationsState | null = null;
    let encryptedUpdatedTitle: string | null = null;

    const storedChat = await chatDB.getChat(payload.chat_id);
    const chat = storedChat ? { ...storedChat } : null;
    if (!isCurrent()) return;
    if (payload.user_message_id) {
      const messages = await chatDB.getMessagesForChat(payload.chat_id);
      const userMessages = messages?.filter(message => message.role === 'user' && message.status !== 'failed');
      const latestUser = userMessages?.[userMessages.length - 1];
      latestUserMatches = !latestUser || latestUser.message_id === payload.user_message_id;
      if (!isCurrent()) return;
    }
    if (!chat) {
      console.debug(
        `[ChatSyncService:AI] Ignoring post-processing results for deleted/missing chat ${payload.chat_id}`,
      );
      return;
    }
    // The notice appeared at completion with a reply excerpt; now that the summary
    // exists, show it instead. Display only: it never reaches storage or the server.
    // A recovered or re-synced turn is not the "current" metadata turn, yet its notice still
    // needs the headline: only the owner and the latest user message gate it.
    if (
      payload.notification_headline && ownerIsCurrent() && latestUserMatches &&
      !isChatVisiblyActive(payload.chat_id) && !chat.is_sub_chat && !chat.parent_id
    ) {
      // The mate image needs the category; a first-turn notice may have been shown before it existed.
      let noticeCategory: string | undefined = chat.category || undefined;
      if (!noticeCategory && chat.encrypted_category) {
        try {
          await chatKeyManager.withKey(payload.chat_id, "decrypt-notice-category", async (noticeKey) => {
            noticeCategory = (await decryptWithChatKey(chat.encrypted_category!, noticeKey)) || undefined;
          });
        } catch (categoryError) {
          console.debug("[ChatSyncService:AI] Could not decrypt category for the chat notice:", categoryError);
        }
      }
      let noticeTitle: string | undefined = chat.title || undefined;
      if (!noticeTitle && chat.encrypted_title) {
        try {
          await chatKeyManager.withKey(payload.chat_id, "decrypt-notice-title", async (noticeKey) => {
            noticeTitle = (await decryptWithChatKey(chat.encrypted_title!, noticeKey)) || undefined;
          });
        } catch (titleError) {
          console.debug("[ChatSyncService:AI] Could not decrypt title for the chat notice:", titleError);
        }
      }
      if (ownerIsCurrent() && !isChatVisiblyActive(payload.chat_id)) {
        const shown = notificationStore.applyChatHeadline(payload.chat_id, payload.notification_headline, noticeCategory, noticeTitle);
        console.info("[Notifications] Chat notice headline", { chatID: payload.chat_id, shown });
      }
    } else {
      console.info("[Notifications] Chat notice headline skipped", {
        chatID: payload.chat_id,
        hasHeadline: Boolean(payload.notification_headline),
        ownerIsCurrent: ownerIsCurrent(),
        latestUserMatches,
        visible: isChatVisiblyActive(payload.chat_id),
      });
    }
    if (ownerIsCurrent() && turnIsCurrent()) {
      void persistPostProcessingComposerFallback(payload, serviceInstance, (suggestion) => {
        serviceInstance.dispatchEvent(new CustomEvent("composerGhostSuggestion", {
          detail: { chat_id: payload.chat_id, ...suggestion },
        }));
      }).catch((error) => console.warn("[ChatSyncService:AI] Could not save encrypted composer fallback", error));
    }
    const sourceMetadataV =
      typeof payload.source_metadata_v === "number" &&
      Number.isFinite(payload.source_metadata_v)
        ? payload.source_metadata_v
        : null;

    // KEYS-04: converted from getKeySync+getKey to withKey for key-before-content guarantee.
    // Post-processing encryption buffers until key is available rather than failing immediately.
    let postProcessingKey: Uint8Array | null = null;
    try {
      await chatKeyManager.withKey(
        payload.chat_id,
        "encrypt-ai-post-processing",
        async (key) => {
          postProcessingKey = key;
        },
      );
    } catch (keyError) {
      console.error(
        `[ChatSyncService:AI] CRITICAL: No chat key available for post-processing of chat ${payload.chat_id}. ` +
          `Skipping encryption of follow-ups/summary/tags to prevent data corruption.`,
        keyError,
      );
      return;
    }
    if (!postProcessingKey) return; // Safety — should not happen after withKey resolves
    const chatKey: Uint8Array = postProcessingKey;
    if (!isCurrent()) return;
    if (
      !(await ensureChatKeySafeForWrite(
        payload.chat_id,
        chatKey,
        "post-processing metadata encryption",
      ))
    ) {
      return;
    }
    // Encrypt and save follow-up suggestions to chat record (last 18)
    // CRITICAL FIX: await encryption operation since encryptArrayWithChatKey is async
    if (
      turnIsCurrent() && payload.follow_up_request_suggestions &&
      payload.follow_up_request_suggestions.length > 0
    ) {
      encryptedFollowUpSuggestions = await encryptArrayWithChatKey(
        payload.follow_up_request_suggestions.slice(0, 18), // Keep last 18
        chatKey,
      );

      chat.encrypted_follow_up_request_suggestions =
        encryptedFollowUpSuggestions;
      console.debug(
        `[ChatSyncService:AI] Saved ${payload.follow_up_request_suggestions.length} follow-up suggestions for chat ${payload.chat_id}`,
      );
    }

    // Save new chat suggestions to separate store (keep last 50)
    // Encrypt each suggestion with master key for global pool
    if (
      turnIsCurrent() && payload.new_chat_request_suggestions &&
      payload.new_chat_request_suggestions.length > 0
    ) {
      await chatDB.saveNewChatSuggestions(
        payload.new_chat_request_suggestions,
        payload.chat_id,
      );

      // Encrypt new chat suggestions for server sync (max 6)
      // CRITICAL FIX: await all encryption operations since encryptWithMasterKey is async
      encryptedNewChatSuggestions = await Promise.all(
        payload.new_chat_request_suggestions
          .slice(0, 6)
          .map(async (suggestion) => {
            const encrypted = await encryptWithMasterKey(suggestion);
            if (!encrypted)
              throw new Error("Failed to encrypt new chat suggestion");
            return encrypted;
          }),
      );

      console.debug(
        `[ChatSyncService:AI] Saved ${payload.new_chat_request_suggestions.length} new chat suggestions`,
      );
    }

    // Encrypt chat summary and tags
    // CRITICAL FIX: await all encryption operations since encrypt functions are async
    if (payload.chat_summary && (turnIsCurrent() || versionedSummary)) {
      const latestChatForSummary = await chatDB.getChat(payload.chat_id);
      const latestMetadataV = Math.max(
        latestChatForSummary?.metadata_v ?? 0,
        chat.metadata_v ?? 0,
      );
      const summaryWasAlreadyChanged = Boolean(
        latestChatForSummary?.encrypted_chat_summary ??
          chat.encrypted_chat_summary,
      );
      if (
        sourceMetadataV !== null &&
        latestMetadataV > sourceMetadataV &&
        summaryWasAlreadyChanged
      ) {
        console.info(
          `[ChatSyncService:AI] Skipping stale post-processing summary update for chat ${payload.chat_id} ` +
            `(source_metadata_v=${sourceMetadataV}, current_metadata_v=${latestMetadataV})`,
        );
      } else {
        encryptedChatSummary = await encryptWithChatKey(
          payload.chat_summary,
          chatKey,
        );
        chat.encrypted_chat_summary = encryptedChatSummary;
      }
    }

    if (turnIsCurrent() && payload.share_cta_text) {
      encryptedShareCtaText = await encryptWithChatKey(
        payload.share_cta_text,
        chatKey,
      );
      chat.encrypted_share_cta_text = encryptedShareCtaText;
    }

    if (turnIsCurrent() && payload.chat_tags && payload.chat_tags.length > 0) {
      encryptedChatTags = await encryptArrayWithChatKey(
        payload.chat_tags.slice(0, 10), // Max 10 tags
        chatKey,
      );
      chat.encrypted_chat_tags = encryptedChatTags;
    }

    // Encrypt and save top recommended apps for this chat
    if (
      turnIsCurrent() && payload.top_recommended_apps_for_user &&
      payload.top_recommended_apps_for_user.length > 0
    ) {
      encryptedTopRecommendedApps = await encryptArrayWithChatKey(
        payload.top_recommended_apps_for_user.slice(0, 5), // Max 5 apps
        chatKey,
      );
      chat.encrypted_top_recommended_apps_for_chat =
        encryptedTopRecommendedApps;
      console.debug(
        `[ChatSyncService:AI] Saved top recommended apps for chat ${payload.chat_id}`,
      );
    }

    // Recommendations exist only in Rust core builds (reconcile runs in the core);
    // flag-off builds ignore payload.recommendations.
    if (RECOMMENDATIONS_IN_BUILD && turnIsCurrent()) {
      try {
        recommendationsState = await nextRecommendationsState(
          payload.chat_id, payload.recommendations ?? [], chat.encrypted_recommendations ?? null, chatKey,
        );
        if (recommendationsState) {
          encryptedRecommendations = await encryptRecommendationsState(recommendationsState, chatKey);
          chat.encrypted_recommendations = encryptedRecommendations;
        }
      } catch (error) {
        // Recommendations are optional output; they must not block follow-ups, title or summary.
        console.error(
          `[ChatSyncService:AI] Could not reconcile recommendations for chat ${payload.chat_id}`,
          error,
        );
        recommendationsState = null;
        encryptedRecommendations = null;
      }
    }

    // OPE-265: Encrypt and save updated chat title if the postprocessor determined a title change is needed.
    // Manual title edits that happen while AI post-processing is still running must win over stale generated titles.
    if (payload.updated_chat_title && (turnIsCurrent() || versionedTitle)) {
      const sourceTitleV =
        typeof payload.source_title_v === "number" &&
        Number.isFinite(payload.source_title_v)
          ? payload.source_title_v
          : null;
      const latestChatForTitle = await chatDB.getChat(payload.chat_id);
      const latestTitleV = latestChatForTitle?.title_v ?? chat.title_v ?? 0;
      if (sourceTitleV !== null && latestTitleV > sourceTitleV) {
        console.info(
          `[ChatSyncService:AI] Skipping stale post-processing title update for chat ${payload.chat_id} ` +
            `(source_title_v=${sourceTitleV}, current_title_v=${latestTitleV})`,
        );
      } else {
        encryptedUpdatedTitle = await encryptWithChatKey(
          payload.updated_chat_title,
          chatKey,
        );
        if (encryptedUpdatedTitle) {
          chat.encrypted_title = encryptedUpdatedTitle;
          chat.title_v = Math.max(chat.title_v || 0, latestTitleV) + 1;
          console.info(
            `[ChatSyncService:AI] Post-processing title update: '${payload.updated_chat_title}' (title_v: ${chat.title_v})`,
          );
        }
      }
    }

    // Update chat with all encrypted metadata at once
    if (
      payload.follow_up_request_suggestions?.length > 0 ||
      payload.chat_summary ||
      payload.share_cta_text ||
      payload.chat_tags?.length > 0 ||
      encryptedTopRecommendedApps ||
      encryptedRecommendations ||
      encryptedUpdatedTitle
    ) {
      const persisted = await persistGeneratedChatMetadata(chatDB, storedChat!, {
        ...(encryptedFollowUpSuggestions ? { encrypted_follow_up_request_suggestions: encryptedFollowUpSuggestions } : {}),
        ...(encryptedChatSummary ? { encrypted_chat_summary: encryptedChatSummary } : {}),
        ...(encryptedShareCtaText ? { encrypted_share_cta_text: encryptedShareCtaText } : {}),
        ...(encryptedChatTags ? { encrypted_chat_tags: encryptedChatTags } : {}),
        ...(encryptedTopRecommendedApps ? { encrypted_top_recommended_apps_for_chat: encryptedTopRecommendedApps } : {}),
        ...(encryptedRecommendations ? { encrypted_recommendations: encryptedRecommendations } : {}),
        ...(encryptedUpdatedTitle ? { encrypted_title: encryptedUpdatedTitle, title_v: (storedChat!.title_v ?? 0) + 1 } : {}),
      }, isCurrent, (patch) => {
        if (turnIsCurrent()) return patch;
        return {
          ...(versionedTitle && patch.encrypted_title ? { encrypted_title: patch.encrypted_title, title_v: patch.title_v } : {}),
          ...(versionedSummary && patch.encrypted_chat_summary ? { encrypted_chat_summary: patch.encrypted_chat_summary } : {}),
        };
      });
      if (!persisted || !isCurrent()) return;
      if (!turnIsCurrent()) {
        encryptedFollowUpSuggestions = null;
        encryptedNewChatSuggestions = [];
        encryptedShareCtaText = null;
        encryptedChatTags = null;
        encryptedTopRecommendedApps = null;
        encryptedRecommendations = null;
        recommendationsState = null;
      }
      if (persisted.encrypted_title !== encryptedUpdatedTitle) encryptedUpdatedTitle = null;
      if (persisted.encrypted_chat_summary !== encryptedChatSummary) encryptedChatSummary = null;
      Object.assign(chat, persisted);
      // CRITICAL: Invalidate metadata cache so context menu shows updated summary
      chatMetadataCache.invalidateChat(payload.chat_id);
      console.debug(
        `[ChatSyncService:AI] Updated chat ${payload.chat_id} with encrypted post-processing metadata`,
      );

      // CRITICAL: Dispatch chatUpdated so Chats.svelte updates its in-memory chat list.
      // Without this, the chat object held by the sidebar still has encrypted_chat_summary=null
      // and the context menu won't show the summary until a full page reload.
      serviceInstance.dispatchEvent(
        new CustomEvent("chatUpdated", {
          detail: {
            chat_id: payload.chat_id,
            type: "post_processing_metadata",
            chat,
          },
        }),
      );
    }

    // Sync encrypted data back to Directus via WebSocket
    if (
      encryptedFollowUpSuggestions ||
      encryptedNewChatSuggestions.length > 0 ||
      encryptedChatSummary ||
      encryptedShareCtaText ||
      encryptedChatTags ||
      encryptedTopRecommendedApps ||
      encryptedRecommendations ||
      encryptedUpdatedTitle
    ) {
      const { sendPostProcessingMetadataImpl } =
        await import("./chatSyncServiceSenders");
      // OPE-314: Include encrypted_chat_key so server-side immutability guard can
      // validate metadata was encrypted with the correct key. Without this, a stale
      // key on a secondary device would produce metadata the primary device can't decrypt.
      const chatRecord = await chatDB.getChat(payload.chat_id);
      const encryptedChatKeyForValidation = chatRecord?.encrypted_chat_key || "";
      if (!isCurrent()) return;
      if (!turnIsCurrent()) {
        encryptedFollowUpSuggestions = null;
        encryptedNewChatSuggestions = [];
        encryptedShareCtaText = null;
        encryptedChatTags = null;
        encryptedTopRecommendedApps = null;
        encryptedRecommendations = null;
        recommendationsState = null;
      }
      await sendPostProcessingMetadataImpl(
        serviceInstance,
        payload.chat_id,
        encryptedFollowUpSuggestions || "",
        encryptedNewChatSuggestions,
        encryptedChatSummary || "",
        encryptedChatTags || "",
        encryptedTopRecommendedApps || "",
        encryptedRecommendations || "",
        encryptedUpdatedTitle || "",
        encryptedShareCtaText || "",
        encryptedChatKeyForValidation,
      );
      console.debug(
        `[ChatSyncService:AI] Sent encrypted post-processing metadata to server for Directus sync`,
      );
    }

    // Aggregate recommendations from recent chats and update user profile
    if (
      turnIsCurrent() && payload.top_recommended_apps_for_user &&
      payload.top_recommended_apps_for_user.length > 0
    ) {
      await aggregateAndUpdateTopRecommendedApps(
        payload.top_recommended_apps_for_user,
      );
    }

    // Dispatch event to notify components (e.g., to update UI with new suggestions)
    if (!ownerIsCurrent() || !turnIsCurrent()) return;
    if (recommendationsState) setChatRecommendations(payload.chat_id, recommendationsState);
    const event = new CustomEvent("postProcessingCompleted", {
      detail: {
        chatId: payload.chat_id,
        taskId: payload.task_id,
        turnId: payload.turn_id,
        userMessageId: payload.user_message_id,
        followUpSuggestions: payload.follow_up_request_suggestions,
        recommendations: recommendationsState?.items ?? [],
        taskProposals: payload.task_proposals || [],
        taskUpdateProposals: payload.task_update_proposals || [],
        harmfulResponse: payload.harmful_response,
      },
    });
    console.info(
      `[ChatSyncService:AI] 🚀 Dispatching 'postProcessingCompleted' event for chat ${payload.chat_id} with ${payload.follow_up_request_suggestions?.length || 0} follow-up suggestions`,
    );
    serviceInstance.dispatchEvent(event);
    console.debug(`[ChatSyncService:AI] ✅ Event dispatched successfully`);
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] Error handling post-processing results for chat ${payload.chat_id}:`,
      error,
    );
  }
}

/**
 * State after a completed current turn, or null when nothing changes. Items are the
 * Rust-reconciled recommendations of this turn; a turn without any clears the open items.
 */
async function nextRecommendationsState(
  chatId: string,
  incoming: ChatRecommendation[],
  storedCiphertext: string | null,
  chatKey: Uint8Array,
): Promise<ChatRecommendationsState | null> {
  const previous = storedCiphertext
    ? await decryptRecommendationsState(storedCiphertext, chatKey, chatId)
    : null;
  if (incoming.length === 0) {
    if (!previous || previous.items.length === 0) return null;
    return { ...previous, items: [], updated_at: Math.floor(Date.now() / 1000) };
  }
  return reconcileIncomingRecommendations(incoming, previous);
}

/**
 * Aggregates top recommended apps from the last 20 chats and updates user profile.
 * This runs client-side to maintain zero-knowledge architecture.
 */
async function aggregateAndUpdateTopRecommendedApps(
  currentChatApps: string[],
): Promise<void> {
  try {
    const { chatDB } = await import("./db");
    const { chatListCache } = await import("./chatListCache");

    // OPE-216: Prefer in-memory cache to avoid redundant IDB reads.
    const allChats =
      chatListCache.getCache() ?? (await chatDB.getAllChats());
    const sortedChats = allChats
      .filter((chat) => chat.last_edited_overall_timestamp)
      .sort(
        (a, b) =>
          (b.last_edited_overall_timestamp || 0) -
          (a.last_edited_overall_timestamp || 0),
      )
      .slice(0, 20); // Last 20 chats

    // Collect all recommended apps from these chats
    const appCounts = new Map<string, number>();

    for (const chat of sortedChats) {
      if (chat.encrypted_top_recommended_apps_for_chat) {
        try {
          // KEYS-04: getKeySync acceptable here -- optional enrichment, null handled gracefully (skips chat)
          const chatKey = chatKeyManager.getKeySync(chat.chat_id);
          if (!chatKey) {
            console.debug(
              `[AggregateApps] No chat key available for chat ${chat.chat_id}, skipping`,
            );
            continue;
          }
          const decryptedApps = await decryptArrayWithChatKey(
            chat.encrypted_top_recommended_apps_for_chat,
            chatKey,
          );

          // Count each app
          if (decryptedApps && Array.isArray(decryptedApps)) {
            for (const appId of decryptedApps) {
              if (typeof appId === "string" && appId.length > 0) {
                appCounts.set(appId, (appCounts.get(appId) || 0) + 1);
              }
            }
          }
        } catch (error) {
          console.warn(
            `[AggregateApps] Failed to decrypt apps for chat ${chat.chat_id}:`,
            error,
          );
          // Continue with other chats
        }
      }
    }

    // Also include current chat's apps
    for (const appId of currentChatApps) {
      if (typeof appId === "string" && appId.length > 0) {
        appCounts.set(appId, (appCounts.get(appId) || 0) + 1);
      }
    }

    // Get top 5 most mentioned apps
    const topApps = Array.from(appCounts.entries())
      .sort((a, b) => b[1] - a[1]) // Sort by count descending
      .slice(0, 5)
      .map(([appId]) => appId); // Extract app IDs

    // Update user profile in IndexedDB (decrypted)
    const { updateProfile } = await import("../stores/userProfile");
    updateProfile({
      top_recommended_apps: topApps,
    });

    // Encrypt and sync to server for Directus storage
    await syncTopRecommendedAppsToServer(topApps);

    console.debug(`[AggregateApps] Updated top recommended apps:`, topApps);
  } catch (error) {
    console.error(
      "[AggregateApps] Error aggregating top recommended apps:",
      error,
    );
  }
}

/**
 * Encrypts and syncs top recommended apps to server for Directus storage.
 */
async function syncTopRecommendedAppsToServer(appIds: string[]): Promise<void> {
  try {

    if (appIds.length === 0) {
      return; // Don't sync empty arrays
    }

    // Encrypt array using master key
    // Convert array to JSON string first, then encrypt with master key
    // This follows the same pattern as encryptArrayWithChatKey but uses master key instead
    const jsonString = JSON.stringify(appIds);
    const encrypted = await encryptWithMasterKey(jsonString);
    if (!encrypted) {
      throw new Error("Failed to encrypt top recommended apps");
    }

    // Update user profile with encrypted value
    const { updateProfile } = await import("../stores/userProfile");
    updateProfile({
      encrypted_top_recommended_apps: encrypted,
    });

    // TODO: Sync to server via WebSocket when user profile sync is implemented
    // For now, this is stored locally and will be synced during next user profile sync
    console.debug(
      `[SyncApps] Encrypted and stored top recommended apps locally (will sync to server on next profile sync)`,
    );
  } catch (error) {
    console.error("[SyncApps] Error syncing top recommended apps:", error);
  }
}

/**
 * Handle server request for chat history when cache is stale or missing
 * Server sends this when it cannot decrypt cached messages
 */
export async function handleRequestChatHistoryImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { chat_id: string; reason: string; message?: string },
): Promise<void> {
  console.warn(
    `[ChatSyncService:AI] Server requested chat history for chat ${payload.chat_id}. Reason: ${payload.reason}`,
  );

  try {
    // Get all messages for this chat from IndexedDB
    const allMessages = await chatDB.getMessagesForChat(payload.chat_id);

    if (allMessages.length === 0) {
      console.error(
        `[ChatSyncService:AI] No messages found for chat ${payload.chat_id} to send to server`,
      );
      return;
    }

    // Convert to format expected by server (plaintext for AI processing)
    const messageHistory = allMessages.map((msg) => ({
      message_id: msg.message_id,
      role: msg.role,
      content: msg.content, // Plaintext content
      sender_name: msg.sender_name,
      category: msg.category,
      created_at: msg.created_at,
    }));

    console.info(
      `[ChatSyncService:AI] Sending ${messageHistory.length} messages to server for cache refresh`,
    );

    // Get the most recent user message (the one that triggered the request)
    const latestUserMessage = allMessages
      .filter((m) => m.role === "user")
      .sort((a, b) => b.created_at - a.created_at)[0];

    if (!latestUserMessage) {
      console.error(
        `[ChatSyncService:AI] No user message found to resend with history`,
      );
      return;
    }

    // Get chat metadata
    const chat = await chatDB.getChat(payload.chat_id);
    // Use title_v (same as sendNewMessageImpl) — not messages_v — to determine chat_has_title.
    // messages_v can be 1 for inspiration chats that have a pre-existing assistant message
    // but no AI-generated title yet. title_v: 1 means a title was already set at creation,
    // and chat_has_title: true prevents the backend from regenerating/overwriting it.
    const chatHasTitle = (chat?.title_v ?? 0) > 0;

    // Decrypt active_focus_id so the AI uses the correct focus mode system prompt on resend.
    // Without this, the onboarding chat (and any other focus-mode chat) would receive the
    // default mate system prompt instead of the focus-mode-specific one.
    let activeFocusId: string | null = null;
    if (chat?.encrypted_active_focus_id) {
      try {
        const chatKey = await chatKeyManager.getKey(payload.chat_id);
        if (chatKey) {
                    activeFocusId = await decryptWithChatKey(
            chat.encrypted_active_focus_id,
            chatKey,
          );
        }
      } catch (e) {
        console.warn(
          "[ChatSyncService:AI] Failed to decrypt active_focus_id for resend (AI will use default focus):",
          e,
        );
      }
    }

    // OPE-265: Decrypt current title for post-processing title update evaluation
    let currentChatTitle: string | null = null;
    if (chatHasTitle && chat?.encrypted_title) {
      try {
        const chatKey = await chatKeyManager.getKey(payload.chat_id);
        if (chatKey) {
          currentChatTitle = await decryptWithChatKey(
            chat.encrypted_title,
            chatKey,
          );
        }
      } catch (e) {
        console.warn(
          "[ChatSyncService:AI] Failed to decrypt chat title for resend:",
          e,
        );
      }
    }

    let currentChatSummary: string | null = null;
    if (chat?.encrypted_chat_summary) {
      try {
        const chatKey = await chatKeyManager.getKey(payload.chat_id);
        if (chatKey) {
          currentChatSummary = await decryptWithChatKey(
            chat.encrypted_chat_summary,
            chatKey,
          );
        }
      } catch (e) {
        console.warn(
          "[ChatSyncService:AI] Failed to decrypt chat summary for resend:",
          e,
        );
      }
    }

    // Build resend payload. active_focus_id goes at top-level (matches sendNewMessageImpl
    // in chatSyncServiceSenders.ts) so the backend reads it from payload.get("active_focus_id").
    const resendPayload: Record<string, unknown> = {
      chat_id: payload.chat_id,
      message: {
        message_id: latestUserMessage.message_id,
        role: latestUserMessage.role,
        content: latestUserMessage.content,
        created_at: latestUserMessage.created_at,
        sender_name: latestUserMessage.sender_name,
        chat_has_title: chatHasTitle,
        current_chat_title: currentChatTitle,  // OPE-265
        current_chat_title_v: chat?.title_v ?? 0,
        current_chat_metadata_v: chat?.metadata_v ?? chat?.title_v ?? 0,
        current_chat_summary: currentChatSummary,
        current_chat_summary_v: chat?.metadata_v ?? chat?.title_v ?? 0,
      },
      message_history: messageHistory, // Include full history at the same level as normal sends
      // Include encrypted_chat_key for device-sync broadcast (mirrors normal send path)
      encrypted_chat_key: chat?.encrypted_chat_key ?? null,
    };

    if (chat?.encrypted_focus_phase_state) {
      const key = await chatKeyManager.getKey(payload.chat_id);
      if (key) {
        const state = await decryptWithChatKey(chat.encrypted_focus_phase_state, key);
        if (state) resendPayload.focus_phase_state = JSON.parse(state);
      }
    }
    // Only include active_focus_id when it could be decrypted (non-null)
    if (activeFocusId) {
      resendPayload.active_focus_id = activeFocusId;
    }

    console.info(
      `[ChatSyncService:AI] Resending message with ${messageHistory.length} historical messages` +
        (activeFocusId ? ` (focus: ${activeFocusId})` : ""),
    );

    // Import webSocketService
    const { webSocketService } = await import("./websocketService");
    await webSocketService.sendMessage("chat_message_added", resendPayload);
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] Error handling chat history request for chat ${payload.chat_id}:`,
      error,
    );
  }
}

/**
 * Handle embed_update event from server
 * This updates an existing "processing" embed with finished results.
 *
 * CRITICAL: When transitioning from "processing" to "finished", we need to:
 * 1. Encrypt the plaintext content that was stored during processing
 * 2. Create and persist embed key wrappers (master + chat) to IndexedDB
 * 3. Store the encrypted embed properly
 *
 * Without this, the embed key stays only in memory cache and is lost on page refresh,
 * causing fullscreen views to fail loading child embeds.
 */
export async function handleEmbedUpdateImpl(
  serviceInstance: ChatSynchronizationService,
  payload: EmbedUpdatePayload,
): Promise<void> {
  console.info(
    `[ChatSyncService:AI] Received 'embed_update' for embed ${payload.embed_id}`,
  );

  // The store_embed server broadcast has only the hashed chat ID and no
  // producer author/revision. It is a refresh hint for other tabs, never a
  // request to re-encrypt and write the same v1 head back to the server.
  if (!payload.user_id_uuid && /^[a-f0-9]{64}$/i.test(payload.chat_id ?? "")) {
    const { embedStore } = await import("./embedStore");
    embedStore.removeFromMemoryCache(`embed:${payload.embed_id}`);
    serviceInstance.dispatchEvent(new CustomEvent("embedUpdated", {
      detail: { embed_id: payload.embed_id, chat_id: payload.chat_id,
        message_id: payload.message_id, status: payload.status,
        child_embed_ids: payload.child_embed_ids },
    }));
    return;
  }

  // CRITICAL FIX: If this embed was already fully processed by handleSendEmbedDataImpl
  // (which handles encryption, key storage, and Directus persistence), skip the embed_update
  // entirely. The embed_update is redundant in this case and can cause race conditions
  // (e.g., trying to access embed keys before IndexedDB storage completes).
  if (isEmbedAlreadyProcessed(payload.embed_id)) {
    console.debug(
      `[ChatSyncService:AI] embed_update: Skipping ${payload.embed_id} - already fully processed by send_embed_data handler`,
    );
    // FIX: Clear stale in-memory cache (same multi-tab fix as in send_embed_data DUPLICATE path)
    const { embedStore: euEmbedStore } = await import("./embedStore");
    euEmbedStore.removeFromMemoryCache(`embed:${payload.embed_id}`);
    if (payload.child_embed_ids && Array.isArray(payload.child_embed_ids)) {
      for (const childId of payload.child_embed_ids) {
        euEmbedStore.removeFromMemoryCache(`embed:${childId}`);
      }
    }
    // Still dispatch a lightweight UI refresh event (status may have changed)
    serviceInstance.dispatchEvent(
      new CustomEvent("embedUpdated", {
        detail: {
          embed_id: payload.embed_id,
          chat_id: payload.chat_id,
          message_id: payload.message_id,
          status: payload.status,
          child_embed_ids: payload.child_embed_ids,
        },
      }),
    );
    return;
  }

  try {
    // Load the existing embed from cache (may be in-memory only from processing stage)
    const { embedStore } = await import("./embedStore");
    const embedRef = `embed:${payload.embed_id}`;

    // Get the existing embed (from memory cache or IndexedDB)
    const existingEmbedRaw = await embedStore.get(embedRef);
    if (existingEmbedRaw && typeof existingEmbedRaw !== "string") {
      type MutableEmbedRecord = Record<string, unknown> & {
        status?: string;
        encrypted_content?: string;
        encrypted_type?: string;
        hashed_chat_id?: string;
        hashed_message_id?: string;
        hashed_task_id?: string;
        content?: string;
        type?: EmbedType;
        parent_embed_id?: string;
        embed_ids?: string[];
        version_number?: number;
        file_path?: string;
        content_hash?: string;
        text_length_chars?: number;
        is_private?: boolean;
        is_shared?: boolean;
        createdAt?: number;
        updatedAt?: number;
        app_id?: string;
        skill_id?: string;
        chat_id?: string;
        user_id?: string;
      };
      const existingEmbed = existingEmbedRaw as MutableEmbedRecord;
      // A recovered finished head is already canonical. embed_update carries no
      // producer revision or history row, so this status hint cannot authorize a
      // second ciphertext at the same version. The sealed send_embed_data event
      // (or a real versioned edit) owns persistence of changed content.
      const updateChatId = payload.chat_id || existingEmbed.chat_id;
      if (updateChatId) {
        const { hasAcknowledgedRecoveredEmbed, withCanonicalEmbedWrite } =
          await import("./canonicalEmbedWriteCoordinator");
        const alreadyCanonical = await withCanonicalEmbedWrite(payload.embed_id, async (lease) =>
          hasAcknowledgedRecoveredEmbed(lease, updateChatId, existingEmbed.version_number ?? 1));
        if (alreadyCanonical) {
          embedStore.removeFromMemoryCache(embedRef);
          serviceInstance.dispatchEvent(new CustomEvent("embedUpdated", {
            detail: { embed_id: payload.embed_id, chat_id: updateChatId,
              message_id: payload.message_id, status: payload.status,
              child_embed_ids: payload.child_embed_ids },
          }));
          return;
        }
      }
      // STATE MACHINE: Validate transition before applying the status change
      if (existingEmbed.status) {
        try {
          const {
            validateEmbedTransition,
            normalizeEmbedStatus: normalizeStatus,
          } = await import("./embedStateMachine");
          const incomingStatus = normalizeStatus(payload.status);
          // Flag on: the Rust admission decision (TS only when the Rust crypto arm is inactive).
          const rustAdmitted =
            import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
              ? await (
                  await import("./rustCore/embeds/embedDataClient")
                ).admitEmbedEventInRust({
                  currentStatus: existingEmbed.status,
                  incomingStatus:
                    typeof payload.status === "string" ? payload.status : null,
                  currentVersion: null,
                  incomingVersion: null,
                  versionExempt: false,
                })
              : null;
          if (
            !(
              rustAdmitted ??
              validateEmbedTransition(
                existingEmbed.status,
                incomingStatus,
                payload.embed_id,
              )
            )
          ) {
            console.warn(
              `[ChatSyncService:AI] embed_update: Blocked invalid transition ` +
                `'${existingEmbed.status}' → '${incomingStatus}' for embed ${payload.embed_id}. Skipping.`,
            );
            return;
          }
        } catch {
          // Non-blocking: proceed if state machine import fails
        }
      }
      // Check if this embed needs encryption + key storage
      // Processing embeds have plaintext content and only in-memory keys
      const wasProcessing = !existingEmbed.encrypted_content;
      const isNowFinished =
        payload.status === "finished" || payload.status === "completed";

      // Store child embed IDs if provided (for composite embeds)
      if (payload.child_embed_ids && payload.child_embed_ids.length > 0) {
        existingEmbed.embed_ids = payload.child_embed_ids;
        console.debug(
          `[ChatSyncService:AI] embed_update added ${payload.child_embed_ids.length} child embed_ids`,
        );
      }

      // Update timestamp
      existingEmbed.updatedAt = Date.now();

      // CRITICAL FIX: If transitioning from processing to finished, we need to:
      // 1. Encrypt the content and persist key wrappers
      // 2. This ensures the key survives page refresh
      //
      // IMPORTANT: SKIP this if the content is still the "processing" placeholder!
      // The `send_embed_data` event with the actual finished content should handle encryption/storage.
      // This prevents a race condition where `embed_update` arrives before `send_embed_data` finishes,
      // causing the OLD placeholder content to be encrypted and stored to Directus.
      //
      // Detection: If existingEmbed.content contains 'status: processing' or 'status: "processing"',
      // it's still the placeholder and we should NOT encrypt it here.
      const contentString =
        typeof existingEmbed.content === "string" ? existingEmbed.content : "";
      const isStillPlaceholderContent =
        contentString.includes("status: processing") ||
        contentString.includes('status: "processing"') ||
        contentString.includes("status: 'processing'");

      if (isStillPlaceholderContent) {
        // CRITICAL FIX: Don't store to IndexedDB when content is still placeholder!
        // Only update the in-memory status - the send_embed_data (finished) event will store the actual content.
        // Previously, this was calling embedStore.put() with placeholder content, overwriting memory-only data.
        console.warn(
          `[ChatSyncService:AI] embed_update: SKIPPING storage for ${payload.embed_id} - ` +
            `content still contains "processing" status. The send_embed_data event with actual content should handle storage.`,
        );

        // Keep the cached placeholder in `processing`. If we mark it finished here,
        // the final send_embed_data event gets rejected as an invalid finished->finished
        // transition and the real content never replaces the loading preview.

        // Dispatch event for UI refresh (status changed, but content still loading)
        serviceInstance.dispatchEvent(
          new CustomEvent("embedUpdated", {
            detail: {
              embed_id: payload.embed_id,
              chat_id: payload.chat_id,
              message_id: payload.message_id,
              status: payload.status,
              child_embed_ids: payload.child_embed_ids,
              isWaitingForContent: true, // Flag to indicate content is still coming
            },
          }),
        );
        return; // CRITICAL: Early return - don't call embedStore.put() with placeholder content
      }

      // Update status only once the cached content is no longer the processing placeholder.
      existingEmbed.status = payload.status;

      if (wasProcessing && isNowFinished && existingEmbed.content) {
        console.info(
          `[ChatSyncService:AI] embed_update: Transitioning ${payload.embed_id} from processing to finished - encrypting and persisting keys`,
        );

        try {
          // Import crypto utilities
          const { computeSHA256 } = await import("../message_parsing/utils");
          // Get chat_id from payload or existing embed
          const chatId = payload.chat_id || existingEmbed.chat_id;
          // Get user_id from payload (user_id_uuid) or existing embed
          const userId = payload.user_id_uuid || existingEmbed.user_id;

          if (!chatId) {
            console.warn(
              `[ChatSyncService:AI] embed_update: No chat_id available for ${payload.embed_id}, skipping key persistence`,
            );
          } else {
            // Compute hashed IDs
            const hashedChatId = await computeSHA256(chatId);
            const hashedEmbedId = await computeSHA256(payload.embed_id);
            const hashedUserId = userId
              ? await computeSHA256(userId)
              : "unknown";

            // Get or generate embed key (may already exist in memory cache from processing stage)
            let embedKey = await embedStore.getEmbedKey(
              payload.embed_id,
              hashedChatId,
            );
            if (!embedKey) {
              // Key not in cache, generate a new one
              embedKey = generateEmbedKey();
              console.debug(
                `[ChatSyncService:AI] embed_update: Generated new embed key for ${payload.embed_id}`,
              );
            } else {
              console.debug(
                `[ChatSyncService:AI] embed_update: Using cached embed key for ${payload.embed_id}`,
              );
            }

            // CRITICAL: Cache the embed key immediately after generation/retrieval
            // This prevents race conditions where concurrent operations try to access the key
            embedStore.setEmbedKeyInCache(
              payload.embed_id,
              embedKey,
              hashedChatId,
            );
            embedStore.setEmbedKeyInCache(
              payload.embed_id,
              embedKey,
              undefined,
            ); // master fallback
            console.debug(
              `[ChatSyncService:AI] embed_update: ✅ Cached embed key immediately for ${payload.embed_id}`,
            );

            // If this embed has child embed_ids, pre-cache the key for children immediately
            if (
              // Application files and authored results have independent keys;
              // their membership does not grant the parent key authority.
              existingEmbed.type !== "application" &&
              existingEmbed.type !== "authored_results" &&
              existingEmbed.embed_ids &&
              Array.isArray(existingEmbed.embed_ids) &&
              existingEmbed.embed_ids.length > 0
            ) {
              console.debug(
                `[ChatSyncService:AI] embed_update: Pre-caching parent key for ${existingEmbed.embed_ids.length} known child embeds`,
              );
              for (const childEmbedId of existingEmbed.embed_ids) {
                embedStore.setEmbedKeyInCache(
                  childEmbedId,
                  embedKey,
                  hashedChatId,
                );
                embedStore.setEmbedKeyInCache(
                  childEmbedId,
                  embedKey,
                  undefined,
                ); // 'master' fallback
              }
            }

            // Encrypt the content
            const plaintextContent = existingEmbed.content;
            const encryptedContent = await encryptWithEmbedKey(
              plaintextContent,
              embedKey,
            );
            if (!encryptedContent) {
              throw new Error("Failed to encrypt embed content");
            }

            // Encrypt the type if available
            let encryptedType: string | undefined;
            if (existingEmbed.type) {
              encryptedType =
                (await encryptWithEmbedKey(existingEmbed.type, embedKey)) ||
                undefined;
            }

            // Create key wrappers (only for parent embeds)
            const isChildEmbed = !!existingEmbed.parent_embed_id;
            let embedKeysForServer: Array<Record<string, unknown>> = [];

            if (!isChildEmbed) {
              // Create master key wrapper
              const wrappedMasterKey =
                await wrapEmbedKeyWithMasterKey(embedKey);
              if (!wrappedMasterKey) {
                throw new Error("Failed to wrap embed key with master key");
              }

              // KEYS-04: converted from getKeySync+getKey to withKey for key-before-content guarantee
              // Create chat key wrapper — use ChatKeyManager (never generate a wrong key)
              let chatKey: Uint8Array | null = null;
              await chatKeyManager.withKey(
                chatId,
                "wrap-embed-key-with-chat-key",
                async (key) => {
                  chatKey = key;
                },
              );
              if (!chatKey) {
                throw new Error(
                  `No chat key available for embed key wrapping (chat ${chatId})`,
                );
              }
              if (
                !(await ensureChatKeySafeForWrite(
                  chatId,
                  chatKey,
                  "embed_update key wrapping",
                ))
              ) {
                throw new Error(
                  `Unsafe chat key for embed key wrapping (chat ${chatId})`,
                );
              }
              const wrappedChatKey = await wrapEmbedKeyWithChatKey(
                embedKey,
                chatKey,
              );
              if (!wrappedChatKey) {
                throw new Error("Failed to wrap embed key with chat key");
              }

              // Store key wrappers to IndexedDB
              const now = Math.floor(Date.now() / 1000);
              const embedKeysForStorage = [
                {
                  hashed_embed_id: hashedEmbedId,
                  key_type: "master" as const,
                  hashed_chat_id: null,
                  encrypted_embed_key: wrappedMasterKey,
                  hashed_user_id: hashedUserId,
                  created_at: now,
                },
                {
                  hashed_embed_id: hashedEmbedId,
                  key_type: "chat" as const,
                  hashed_chat_id: hashedChatId,
                  encrypted_embed_key: wrappedChatKey,
                  hashed_user_id: hashedUserId,
                  created_at: now,
                },
              ];

              await embedStore.storeEmbedKeys(embedKeysForStorage);
              embedKeysForServer = embedKeysForStorage;
              console.info(
                `[ChatSyncService:AI] embed_update: ✅ Stored key wrappers for ${payload.embed_id} to IndexedDB`,
              );
            }

            // Update the embed with encrypted content
            existingEmbed.encrypted_content = encryptedContent;
            existingEmbed.encrypted_type = encryptedType;
            existingEmbed.hashed_chat_id = hashedChatId;
            // Clear plaintext content (it's now encrypted)
            delete existingEmbed.content;

            // NOTE: Primary key caching is now done immediately after key generation (above)
            // This section kept as safety fallback - won't hurt to re-cache the same values

            // Build encrypted embed object for putEncrypted (new format with separate fields)
            // This is the same format used by handleSendEmbedDataImpl for finalized embeds
            const hashedMessageId = payload.message_id
              ? await computeSHA256(payload.message_id)
              : existingEmbed.hashed_message_id;

            const encryptedEmbedForStorage = {
              embed_id: payload.embed_id,
              encrypted_type: encryptedType,
              encrypted_content: encryptedContent,
              status: existingEmbed.status,
              hashed_chat_id: hashedChatId,
              hashed_message_id: hashedMessageId,
              hashed_task_id: existingEmbed.hashed_task_id,
              hashed_user_id: hashedUserId,
              embed_ids: existingEmbed.embed_ids,
              parent_embed_id: existingEmbed.parent_embed_id,
              version_number: existingEmbed.version_number,
              file_path: existingEmbed.file_path,
              content_hash: existingEmbed.content_hash,
              text_length_chars: existingEmbed.text_length_chars,
              is_private: existingEmbed.is_private ?? false,
              is_shared: existingEmbed.is_shared ?? false,
              createdAt: existingEmbed.createdAt,
              updatedAt: existingEmbed.updatedAt,
            };

            // Extract app_id/skill_id from plaintext content for metadata
            const preExtractedMetadata = {
              app_id: existingEmbed.app_id,
              skill_id: existingEmbed.skill_id,
            };

            // Use putEncrypted for proper separate field storage (instead of put)
            // This ensures embed_ids is stored as a separate field that can be queried
            await embedStore.putEncrypted(
              embedRef,
              encryptedEmbedForStorage,
              existingEmbed.type,
              plaintextContent,
              preExtractedMetadata,
            );

            console.info(
              `[ChatSyncService:AI] embed_update: ✅ Encrypted and stored ${payload.embed_id} with putEncrypted`,
            );

            // Send encrypted embed to server for Directus storage
            try {
              const sendersModule = await import("./chatSyncServiceSenders");
              const sendStoreFunction =
                sendersModule.sendStoreEmbedImpl ||
                (
                  sendersModule as {
                    default?: {
                      sendStoreEmbedImpl?: typeof sendersModule.sendStoreEmbedImpl;
                    };
                  }
                ).default?.sendStoreEmbedImpl;

              if (typeof sendStoreFunction === "function") {
                // CRITICAL: Normalize camelCase timestamps to snake_case Unix seconds for Directus
                const nowSecs = Math.floor(Date.now() / 1000);
                const { createdAt, updatedAt, ...restFields } =
                  encryptedEmbedForStorage;
                const storePayload = {
                  ...restFields,
                  created_at: normalizeToUnixSeconds(createdAt, nowSecs),
                  updated_at: normalizeToUnixSeconds(updatedAt, nowSecs),
                };
                await sendStoreFunction(serviceInstance, storePayload,
                  embedKeysForServer.length ? { keys: embedKeysForServer } : undefined, undefined, "stream-update");
                console.debug(
                  `[ChatSyncService:AI] embed_update: Sent encrypted embed to server for ${payload.embed_id}`,
                );
              }
            } catch (sendError) {
              // Non-fatal - embed is stored locally
              console.warn(
                `[ChatSyncService:AI] embed_update: Failed to send encrypted embed to server:`,
                sendError,
              );
            }

            // Skip the regular put() call since we've already stored via putEncrypted
            // Dispatch event for UI to refresh the embed preview
            serviceInstance.dispatchEvent(
              new CustomEvent("embedUpdated", {
                detail: {
                  embed_id: payload.embed_id,
                  chat_id: payload.chat_id,
                  message_id: payload.message_id,
                  status: payload.status,
                  child_embed_ids: payload.child_embed_ids,
                },
              }),
            );
            return; // Early return - already handled storage and event dispatch
          }
        } catch (encryptError) {
          console.error(
            `[ChatSyncService:AI] embed_update: Failed to encrypt/persist keys for ${payload.embed_id}:`,
            encryptError,
          );
          // Continue anyway - embed will still be stored (unencrypted), just won't survive page refresh well
        }
      }

      // Save updated embed (for non-encryption cases or fallback)
      await embedStore.put(embedRef, existingEmbed, existingEmbed.type);

      console.info(
        `[ChatSyncService:AI] Updated embed ${payload.embed_id} to status ${payload.status}`,
      );

      // Dispatch event for UI to refresh the embed preview
      serviceInstance.dispatchEvent(
        new CustomEvent("embedUpdated", {
          detail: {
            embed_id: payload.embed_id,
            chat_id: payload.chat_id,
            message_id: payload.message_id,
            status: payload.status,
            child_embed_ids: payload.child_embed_ids,
          },
        }),
      );
    } else {
      // CRITICAL FIX: If embed doesn't exist yet, request it from server
      // This can happen if embed_update is sent before send_embed_data is processed
      // or if the embed was not properly stored
      console.warn(
        `[ChatSyncService:AI] Embed ${payload.embed_id} not found in cache for update. Requesting from server.`,
      );

      // Request embed from server via request_embed event
      const { sendRequestEmbed } = await import("./chatSyncServiceSenders");
      try {
        await sendRequestEmbed(serviceInstance, payload.embed_id);
        console.info(
          `[ChatSyncService:AI] Requested embed ${payload.embed_id} from server`,
        );
      } catch (error) {
        console.error(
          `[ChatSyncService:AI] Error requesting embed ${payload.embed_id} from server:`,
          error,
        );
      }
    }
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] Error handling embed_update for embed ${payload.embed_id}:`,
      error,
    );
  }
}

// Type alias for the inner embed data structure (used when WebSocket passes payload directly)
type EmbedDataPayload = SendEmbedDataPayload["payload"];


/**
 * Handle send_embed_data event from server
 * This receives plaintext TOON content, encrypts it client-side, stores in IndexedDB,
 * and sends the encrypted version back to server for Directus storage.
 */
export async function handleSendEmbedDataImpl(
  serviceInstance: ChatSynchronizationService,
  payload: SendEmbedDataPayload,
  persistenceIndexes?: {
    hashed_chat_id: string;
    hashed_message_id: string;
    hashed_user_id: string;
  },
  options?: { localOnly?: boolean },
): Promise<void> {
  // FIX: The WebSocket service extracts rawMessage.payload and passes it to handlers,
  // so 'payload' here is already the inner embed data object, NOT the full message structure.
  // Handle both cases for backwards compatibility:
  // 1. payload.embed_id exists: WebSocket passed inner payload directly (correct behavior)
  // 2. payload.payload.embed_id exists: Full message structure was passed (legacy/edge case)
  const payloadWithEmbedId = payload as unknown as EmbedDataPayload;
  const payloadWithNestedData = payload as SendEmbedDataPayload;
  const embedData: EmbedDataPayload | undefined = payloadWithEmbedId.embed_id
    ? payloadWithEmbedId
    : payloadWithNestedData.payload;

  if (!embedData?.embed_id) {
    console.warn(
      "[ChatSyncService:AI] Received send_embed_data payload without embed_id. Raw payload:",
      payload,
    );
    return;
  }
  // Enhanced logging for send_embed_data events (helps debug composite embed issues)
  const contentPreview =
    typeof embedData.content === "string"
      ? embedData.content.substring(0, 300)
      : "NOT_STRING";
  const hasResultsInContent =
    typeof embedData.content === "string" &&
    embedData.content.includes("results:");
  const hasEmbedIdsInContent =
    typeof embedData.content === "string" &&
    embedData.content.includes("embed_ids:");
  const embedIdsInPayload = embedData.embed_ids;
  console.info(
    `[ChatSyncService:AI] [EMBED_EVENT] 📦 Received 'send_embed_data' for embed ${embedData.embed_id}:\n` +
      `  status=${embedData.status}, type=${embedData.type}\n` +
      `  hasResultsInContent=${hasResultsInContent}, hasEmbedIdsInContent=${hasEmbedIdsInContent}\n` +
      `  embedIdsInPayload=${JSON.stringify(embedIdsInPayload)} (count=${embedIdsInPayload?.length || 0})\n` +
      `  contentPreview="${contentPreview}..."`,
  );

  // DEBUG: Check if embedData contains any Promises
  for (const [key, value] of Object.entries(embedData)) {
    if (value instanceof Promise) {
      console.error(
        `[ChatSyncService:AI] ERROR: embedData field "${key}" is a Promise!`,
        value,
      );
    }
  }

  // STATE MACHINE: Validate transition from current status (if embed exists in memory)
  // Uses the embed state machine to prevent invalid transitions and duplicate events.
  // See: frontend/packages/ui/src/services/embedStateMachine.ts
  try {
    const {
      EmbedStatus,
      validateEmbedTransition,
      normalizeEmbedStatus: normalizeStatus,
    } = await import("./embedStateMachine");
    const { embedStore: stateCheckStore } = await import("./embedStore");
    const stateCheckRef = `embed:${embedData.embed_id}`;
    const existingEntry = await stateCheckStore.get(stateCheckRef);
    const existingStatus =
      existingEntry && typeof existingEntry !== "string"
        ? typeof existingEntry.status === "string"
          ? existingEntry.status
          : null
        : null;
    if (existingStatus) {
      const currentStatus = existingStatus;
      const incomingStatus = normalizeStatus(embedData.status);
      const existingVersion =
        existingEntry &&
        typeof existingEntry !== "string" &&
        typeof existingEntry.version_number === "number"
          ? existingEntry.version_number
          : undefined;
      // Flag on: the Rust admission decision (TS only when the Rust crypto arm is inactive).
      const rustAdmitted =
        import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
          ? await (
              await import("./rustCore/embeds/embedDataClient")
            ).admitEmbedEventInRust({
              currentStatus,
              incomingStatus:
                typeof embedData.status === "string" ? embedData.status : null,
              currentVersion: existingVersion ?? null,
              incomingVersion:
                typeof embedData.version_number === "number"
                  ? embedData.version_number
                  : null,
              versionExempt: true,
            })
          : null;
      const isNewerEmbedVersion =
        typeof embedData.version_number === "number" &&
        embedData.version_number > (existingVersion ?? 0);
      const isFinalizedContentRefresh =
        currentStatus === incomingStatus && incomingStatus === EmbedStatus.FINISHED;
      if (
        !(
          rustAdmitted ??
          (isNewerEmbedVersion ||
            isFinalizedContentRefresh ||
            validateEmbedTransition(
              currentStatus,
              incomingStatus,
              embedData.embed_id,
            ))
        )
      ) {
        console.warn(
          `[ChatSyncService:AI] [EMBED_STATE_MACHINE] Blocked invalid transition: ` +
            `'${currentStatus}' → '${incomingStatus}' for embed ${embedData.embed_id}. Skipping event.`,
        );
        return;
      }
    }
  } catch (stateErr) {
    // Non-blocking: if state check fails, proceed with the event (backwards compatible)
    console.debug(
      `[ChatSyncService:AI] State machine check failed (non-blocking):`,
      stateErr,
    );
  }

  try {
    // Determine if this is a "processing" placeholder or a finalized embed
    const isProcessingPlaceholder = embedData.status === "processing";

    if (isProcessingPlaceholder) {
      // ============================================================
      // "PROCESSING" STATUS: In-memory only, but generate key early for children
      // ============================================================
      console.info(
        `[ChatSyncService:AI] Embed ${embedData.embed_id} is "processing" - storing in memory cache for rendering`,
      );

      // CRITICAL FIX: Store the processing embed in memory cache so resolveEmbed() can find it
      // During streaming, the UI renders embed nodes which call resolveEmbed(). If the embed
      // is not in memory cache, resolveEmbed() returns null and "Processing..." is shown.
      // By storing here, the next render cycle will find the embed data.
      try {
        const { embedStore } = await import("./embedStore");
        const embedRef = `embed:${embedData.embed_id}`;

        // Store in memory cache (not persisted to IndexedDB for processing embeds)
        // CRITICAL: Include ALL fields needed for rendering, especially:
        // - skill_id: Determines which component to render (news vs web search)
        // - app_id: Parent app identifier
        // - query: Search query to display in the preview
        // NOTE: Use type assertion for dynamic payload fields that aren't in the base type
        const embedPayload = embedData as Record<string, unknown>;
        embedStore.setInMemoryOnly(embedRef, {
          embed_id: embedData.embed_id,
          type: embedData.type,
          status: embedData.status,
          content: embedData.content, // Plaintext TOON content
          text_preview: embedData.text_preview,
          task_id: embedData.task_id,
          embed_ids: embedData.embed_ids,
          parent_embed_id: embedData.parent_embed_id,
          chat_id: embedData.chat_id,
          message_id: embedData.message_id,
          // CRITICAL: App skill metadata for rendering the correct component
          // These fields come from the server but aren't in the base type definition
          skill_id: embedPayload.skill_id as string | undefined,
          app_id: embedPayload.app_id as string | undefined,
          query: embedPayload.query as string | undefined, // Search query for search skills
          provider: embedPayload.provider as string | undefined, // Provider name (e.g., "Brave Search")
          results: embedPayload.results as unknown[] | undefined, // Results array if available
          createdAt: embedData.createdAt || Date.now(),
          updatedAt: embedData.updatedAt || Date.now(),
        });
        const queryStr = embedPayload.query as string | undefined;
        console.info(
          `[ChatSyncService:AI] ✅ Stored processing embed ${embedData.embed_id} in memory cache`,
          {
            skill_id: embedPayload.skill_id,
            app_id: embedPayload.app_id,
            query: queryStr?.substring(0, 30),
          },
        );
      } catch (err) {
        console.warn(
          `[ChatSyncService:AI] Failed to store processing embed in memory cache:`,
          err,
        );
      }

      // Register embed_ref for processing embeds so inline links resolve even before finalization.
      // embed_ref lives only in plaintext TOON content (zero-knowledge: never stored unencrypted).
      // We decode here while content is still plaintext and register in the in-memory index only.
      // Also register appId so parse_message.ts can colour the badge correctly immediately.
      try {
        const { embedStore: esForRef } = await import("./embedStore");
        const decodedForRef = await decodeToonContentSafe(embedData.content);
        if (decodedForRef && typeof decodedForRef === "object") {
          const refObj = decodedForRef as Record<string, unknown>;
          if (typeof refObj.embed_ref === "string" && refObj.embed_ref) {
            // Prefer app_id from decoded TOON content; fall back to payload field
            const refAppId =
              typeof refObj.app_id === "string" ? refObj.app_id : null;
            esForRef.registerEmbedRef(
              refObj.embed_ref,
              embedData.embed_id,
              refAppId,
            );
            console.debug(
              `[ChatSyncService:AI] Registered embed_ref (processing) "${refObj.embed_ref}" → ${embedData.embed_id} (appId: ${refAppId})`,
            );
          }
        }
      } catch (refErr) {
        console.debug(
          "[ChatSyncService:AI] Failed to register embed_ref for processing embed:",
          refErr,
        );
      }

      // Derive embed-specific encryption key early (if not already exists)
      // This is CRITICAL for key inheritance: child embeds arrive while parent is still processing
      // and they need the parent's key to encrypt themselves.
      // Uses HKDF(chatKey, embedId) so every tab derives the SAME key — prevents multi-tab race.
      try {
        const { computeSHA256 } = await import("../message_parsing/utils");
        const { embedStore } = await import("./embedStore");
        const { chatKeyManager } = await import("./encryption/ChatKeyManager");
        const hashedChatId = await computeSHA256(embedData.chat_id);

        // Only derive if not already in cache
        const existingKey = await embedStore.getEmbedKey(
          embedData.embed_id,
          hashedChatId,
        );
        if (!existingKey) {
          const chatKey = await chatKeyManager.getKey(embedData.chat_id);
          const hasLocalChat = !!(await chatDB.getChat(embedData.chat_id));
          if (
            chatKey &&
            hasLocalChat &&
            (await ensureChatKeySafeForWrite(
              embedData.chat_id,
              chatKey,
              "early embed key derivation",
              { reportFailure: false },
            ))
          ) {
            // Deterministic derivation: HKDF(chatKey, embedId) — same on every tab
            const newKey = await deriveEmbedKeyFromChatKey(chatKey, embedData.embed_id);
            // Cache the key so children can find it
            embedStore.setEmbedKeyInCache(
              embedData.embed_id,
              newKey,
              hashedChatId,
            );
            embedStore.setEmbedKeyInCache(embedData.embed_id, newKey, undefined); // master fallback
            console.debug(
              `[ChatSyncService:AI] Derived and cached early key (HKDF) for processing parent embed ${embedData.embed_id}`,
            );
          } else {
            console.debug(
              `[ChatSyncService:AI] Chat key not available yet for early embed key derivation — will derive at finalization`,
            );
          }
        }
      } catch (err) {
        console.warn(
          `[ChatSyncService:AI] Failed to derive early key for processing embed:`,
          err,
        );
      }

      // Dispatch event with FULL embed data so UI can render from it directly
      serviceInstance.dispatchEvent(
        new CustomEvent("embedUpdated", {
          detail: {
            embed_id: embedData.embed_id,
            type: embedData.type,
            chat_id: embedData.chat_id,
            message_id: embedData.message_id,
            task_id: embedData.task_id,
            status: embedData.status,
            content: embedData.content, // Plaintext TOON for in-memory rendering
            text_preview: embedData.text_preview,
            embed_ids: embedData.embed_ids,
            parent_embed_id: embedData.parent_embed_id,
            // Include all fields UI might need for rendering
            isProcessing: true,
          },
        }),
      );
    } else if (embedData.status === "cancelled") {
      // Budget-suppressed/cancelled placeholders retain their cleanup-only behavior.
      // Execution errors use the finalized encryption/persistence path below so
      // their failure cards remain resolvable after reload and recovery.
      markEmbedAsError(embedData.embed_id, "cancelled");
      const { embedStore } = await import("./embedStore");
      embedStore.removeFromMemoryCache(`embed:${embedData.embed_id}`);
    } else {
      // ============================================================
      // FINALIZED STATUS (completed/etc): Full encryption and persistence
      // ============================================================
      // Background WebSocket events can arrive before this tab has created the
      // chat shell or before key delivery has warmed ChatKeyManager. Queue the
      // plaintext payload until it can be safely encrypted with the real chat key.
      const alreadyEncrypted =
        (embedData as unknown as Record<string, unknown>).already_encrypted ===
        true;
      if (
        !alreadyEncrypted &&
        embedData.chat_id === SERVER_INCOGNITO_CHAT_ID
      ) {
        if (isEmbedAlreadyProcessed(embedData.embed_id, embedData.version_number)) {
          return;
        }
        markEmbedAsProcessed(embedData.embed_id, embedData.version_number);
        await storeVolatileFinalizedEmbedInMemory(
          serviceInstance,
          embedData,
          "server incognito embeds are not backed by a durable chat key",
        );
        return;
      }
      if (!alreadyEncrypted && embedData.chat_id) {
        if (!(await chatDB.getChat(embedData.chat_id))) {
          if (
            queuePendingFinalizedEmbed(
              serviceInstance,
              embedData,
              `local chat ${embedData.chat_id} is not available yet`,
              options?.localOnly === true,
            )
          ) {
            return;
          }
        }

        const chatKeyForEmbed =
          chatKeyManager.getKeySync(embedData.chat_id) ||
          (await chatKeyManager.getKey(embedData.chat_id));
        if (
          !chatKeyForEmbed ||
          !(await ensureChatKeySafeForWrite(
            embedData.chat_id,
            chatKeyForEmbed,
            "finalized embed deferred processing",
            { reportFailure: false },
          ))
        ) {
          if (
            queuePendingFinalizedEmbed(
              serviceInstance,
              embedData,
              `chat key for ${embedData.chat_id} is not available yet`,
              options?.localOnly === true,
            )
          ) {
            return;
          }
        }
      }

      await storeOwnerPIIMappingsForEmbed(embedData);

      // CRITICAL: Check if this embed has already been processed to prevent duplicate keys
      // The same send_embed_data event may be received multiple times (e.g., duplicate WebSocket messages)
      if (isEmbedAlreadyProcessed(embedData.embed_id, embedData.version_number)) {
        console.warn(
          `[ChatSyncService:AI] [EMBED_EVENT] ⚠️ DUPLICATE DETECTED: Embed ${embedData.embed_id} already processed ` +
            `(status=${embedData.status}, version=${embedData.version_number ?? "n/a"}) - skipping duplicate processing. ` +
            `This should not happen if deduplication is working correctly!`,
        );

        // FIX: Clear stale in-memory cache entries so refetchFromStore() reads
        // from IndexedDB. In multi-tab setups, tab 2 may still hold a "processing"
        // entry from setInMemoryOnly() that putEncrypted() never overwrote (because
        // this tab skipped processing via the DUPLICATE check). Without this,
        // embedStore.get() always returns the stale cache hit and never reaches IDB
        // where the correctly encrypted+finished data lives.
        const { embedStore: dupEmbedStore } = await import("./embedStore");
        dupEmbedStore.removeFromMemoryCache(`embed:${embedData.embed_id}`);
        // Also clear child embed caches — fullscreen views load children via
        // resolveEmbed() which would hit the same stale-cache problem.
        if (embedData.embed_ids && Array.isArray(embedData.embed_ids)) {
          for (const childId of embedData.embed_ids) {
            dupEmbedStore.removeFromMemoryCache(`embed:${childId}`);
          }
        }

        // Still dispatch event for UI refresh, but don't re-encrypt or re-send
        serviceInstance.dispatchEvent(
          new CustomEvent("embedUpdated", {
            detail: {
              embed_id: embedData.embed_id,
              type: embedData.type,
              chat_id: embedData.chat_id,
              message_id: embedData.message_id,
              task_id: embedData.task_id,
              status: embedData.status,
              version_number: embedData.version_number ?? 1,
              child_embed_ids: embedData.embed_ids,
              isProcessing: false,
            },
          }),
        );
        return;
      }

      // Mark as processed BEFORE starting async operations to prevent race conditions
      markEmbedAsProcessed(embedData.embed_id, embedData.version_number);
      console.info(
        `[ChatSyncService:AI] [EMBED_EVENT] Marked embed ${embedData.embed_id} as processed. ` +
          `version=${embedData.version_number ?? "n/a"}; ` +
          `Total processed embeds: ${processedFinalizedEmbeds.size}`,
      );

      // CHECK: If this embed arrives with already_encrypted flag, it means the server
      // is sending back client-encrypted data from Directus (e.g., when the cache had stale
      // "processing" status but Directus had the finished embed). In this case, store directly
      // in IndexedDB without re-encryption and do NOT send back to server (it's already there).
      if (alreadyEncrypted) {
        console.info(
          `[ChatSyncService:AI] Embed ${embedData.embed_id} arrived with already_encrypted=true - storing directly without re-encryption`,
        );

        const { embedStore } = await import("./embedStore");
        const { computeSHA256 } = await import("../message_parsing/utils");
        const embedRef = `embed:${embedData.embed_id}`;
        const rawChatId = embedData.chat_id || "";
        const rawMessageId = embedData.message_id || "";
        const hashedChatId = rawChatId
          ? SHA256_HEX_RE.test(rawChatId)
            ? rawChatId.toLowerCase()
            : await computeSHA256(rawChatId)
          : undefined;
        const hashedMessageId = rawMessageId
          ? SHA256_HEX_RE.test(rawMessageId)
            ? rawMessageId.toLowerCase()
            : await computeSHA256(rawMessageId)
          : undefined;

        // Safety net: If the server included embed_keys (from request_embed handler),
        // store them in IndexedDB so the client can later unwrap the embed key
        // and decrypt the content. Without this, second devices have no way to
        // derive the embed key for inspiration embeds.
        const serverEmbedKeys = (
          embedData as unknown as Record<string, unknown>
        ).embed_keys;
        if (
          serverEmbedKeys &&
          Array.isArray(serverEmbedKeys) &&
          serverEmbedKeys.length > 0
        ) {
          try {
            // Map from Directus field names to EmbedKeyEntry interface
            const keyEntries = serverEmbedKeys.map(
              (k: Record<string, unknown>) => ({
                hashed_embed_id: k.hashed_embed_id as string,
                key_type: k.key_type as "master" | "chat",
                hashed_chat_id: (k.hashed_chat_id as string) || null,
                encrypted_embed_key: k.encrypted_embed_key as string,
                hashed_user_id: k.hashed_user_id as string,
                created_at: k.created_at as number,
              }),
            );
            await embedStore.storeEmbedKeys(keyEntries);
            console.info(
              `[ChatSyncService:AI] Stored ${keyEntries.length} embed_keys from server for embed ${embedData.embed_id}`,
            );
          } catch (keyErr) {
            console.error(
              `[ChatSyncService:AI] Failed to store embed_keys for embed ${embedData.embed_id}:`,
              keyErr,
            );
          }
        }

        // The content and type are already encrypted - store as-is
        const encryptedEmbedForStorage = {
          embed_id: embedData.embed_id,
          encrypted_type: embedData.type, // Already encrypted
          encrypted_content: embedData.content, // Already encrypted
          encrypted_text_preview: embedData.text_preview,
          status: embedData.status,
          hashed_chat_id: hashedChatId,
          hashed_message_id: hashedMessageId,
          embed_ids: embedData.embed_ids,
          parent_embed_id: embedData.parent_embed_id,
          version_number: embedData.version_number ?? 1,
          file_path: embedData.file_path,
          content_hash: embedData.content_hash,
          text_length_chars: embedData.text_length_chars,
          is_private: embedData.is_private ?? false,
          is_shared: embedData.is_shared ?? false,
          createdAt: embedData.createdAt,
          updatedAt: embedData.updatedAt,
        };

        await embedStore.putEncrypted(
          embedRef,
          encryptedEmbedForStorage,
          (embedData.type || "app-skill-use") as EmbedType,
        );
        console.info(
          `[ChatSyncService:AI] ✅ Stored already-encrypted embed ${embedData.embed_id} in IndexedDB (no re-encryption, no server round-trip)`,
        );

        // Dispatch event for UI refresh
        serviceInstance.dispatchEvent(
          new CustomEvent("embedUpdated", {
            detail: {
              embed_id: embedData.embed_id,
              type: embedData.type,
              chat_id: embedData.chat_id,
              message_id: embedData.message_id,
              task_id: embedData.task_id,
              status: embedData.status,
              child_embed_ids: embedData.embed_ids,
              isProcessing: false,
            },
          }),
        );
        return;
      }

      // HYBRID ENCRYPTION: Check if this is a server-managed (Vault) embed
      // If encryption_mode is "vault", we skip local encryption and key generation
      // because the server already has the record and handles decryption via API.
      const encryptionMode = embedData.encryption_mode || "client";
      if (encryptionMode === "vault") {
        console.info(
          `[ChatSyncService:AI] Embed ${embedData.embed_id} uses Vault encryption - skipping local re-encryption`,
        );

        const { embedStore } = await import("./embedStore");
        const embedRef = `embed:${embedData.embed_id}`;

        // Store in local IndexedDB as-is (plaintext content, but marked as vault)
        // We use put() instead of putEncrypted() because put() encrypts with the master key,
        // which is safe for local storage of server-managed metadata.
        await embedStore.put(
          embedRef,
          {
            ...embedData,
            encryption_mode: "vault",
            vault_key_id: embedData.vault_key_id,
          },
          embedData.type as EmbedType,
        );

        console.info(
          `[ChatSyncService:AI] ✅ Stored Vault-managed embed ${embedData.embed_id} locally`,
        );

        // Dispatch event for UI refresh
        serviceInstance.dispatchEvent(
          new CustomEvent("embedUpdated", {
            detail: {
              embed_id: embedData.embed_id,
              chat_id: embedData.chat_id,
              message_id: embedData.message_id,
              task_id: embedData.task_id,
              status: embedData.status,
              child_embed_ids: embedData.embed_ids,
              isProcessing: false,
              encryption_mode: "vault",
            },
          }),
        );
        return;
      }

      // ============================================================
      // DRAFT PDF EMBED: chat_id is null when OCR completes before the
      // message has been sent (the PDF is still in the compose area).
      // The embed cannot be persisted to IndexedDB yet because there is
      // no chat key to wrap the embed key with. We:
      //   1. Store the plaintext TOON in the in-memory cache so that
      //      UnifiedEmbedPreview can decode screenshot credentials and
      //      show the page-1 preview image.
      //   2. Dispatch embedUpdated so MessageInput.svelte can update the
      //      TipTap node from 'processing' → 'finished'.
      // The embed is stored to IndexedDB normally when handleSend()
      // serialises the message content and sends it to the server.
      // ============================================================
      if (!embedData.chat_id) {
        console.info(
          `[ChatSyncService:AI] Embed ${embedData.embed_id} has no chat_id — draft PDF (OCR completed before message sent). ` +
            `Caching in-memory and dispatching embedUpdated for MessageInput.`,
        );
        const decodedDraftPdfContent = await decodeToonContentSafe(embedData.content);
        const draftPdfMetadata =
          decodedDraftPdfContent && typeof decodedDraftPdfContent === "object"
            ? (decodedDraftPdfContent as Record<string, unknown>)
            : null;
        // Store in memory cache (not persisted to IndexedDB) so UnifiedEmbedPreview
        // can call resolveEmbed() → find plaintext TOON → decode screenshot credentials.
        try {
          const { embedStore: esForDraft } = await import("./embedStore");
          const embedRef = `embed:${embedData.embed_id}`;
          esForDraft.setInMemoryOnly(embedRef, {
            embed_id: embedData.embed_id,
            type: embedData.type,
            status: embedData.status,
            content: embedData.content,
            text_preview: embedData.text_preview,
            chat_id: null,
            message_id: null,
            createdAt: embedData.createdAt || Date.now(),
            updatedAt: embedData.updatedAt || Date.now(),
          });
          console.debug(
            `[ChatSyncService:AI] Cached draft PDF embed ${embedData.embed_id} in memory (no IndexedDB)`,
          );
        } catch (cacheErr) {
          // Non-fatal: status will still update; only screenshot preview is affected.
          console.warn(
            `[ChatSyncService:AI] Failed to cache draft PDF embed in memory:`,
            cacheErr,
          );
        }
        serviceInstance.dispatchEvent(
          new CustomEvent("embedUpdated", {
            detail: {
              embed_id: embedData.embed_id,
              type: embedData.type,
              chat_id: null,
              message_id: null,
              status: embedData.status,
              filename: typeof draftPdfMetadata?.filename === "string" ? draftPdfMetadata.filename : undefined,
              pageCount: typeof draftPdfMetadata?.page_count === "number" ? draftPdfMetadata.page_count : undefined,
              child_embed_ids: embedData.embed_ids,
              isProcessing: false,
            },
          }),
        );
        return;
      }

      // Include local ciphertext/key preparation in the same per-embed lease as
      // the canonical head and wrapper receipts. Recovery holds this lease
      // through its exact typed ACK, so neither path can prepare or publish a
      // competing ciphertext midway through the other's commit.
      const { hasAcknowledgedRecoveredEmbed, withCanonicalEmbedWrite } =
        await import("./canonicalEmbedWriteCoordinator");
      await withCanonicalEmbedWrite(embedData.embed_id, async (canonicalLease) => {
      // Generate embed key, encrypt content, store locally, send to Directus
      console.info(
        `[ChatSyncService:AI] Embed ${embedData.embed_id} is finalized (status=${embedData.status}) - encrypting and persisting`,
      );
      // Compile-time flag: the shared Worker's Rust unit chooses the key, encrypts and persists.
      if (import.meta.env.VITE_OPENMATES_RUST_CORE === "1" && !persistenceIndexes &&
        await (await import("./rustCore/embeds/rustStreamedEmbedWrite")).writeStreamedEmbedInRust(serviceInstance, embedData, canonicalLease, options?.localOnly === true)) return;
      // A new version of an existing image is persisted only by the Rust core; this branch would re-hash and overwrite its head.
      if ((embedData as { revision?: unknown }).revision != null) throw new Error("embed_revision_requires_rust_core");

      // Import dependencies
      const embedStoreModule = await import("./embedStore");
      const embedStore = embedStoreModule.embedStore;
      const { computeSHA256 } = await import("../message_parsing/utils");

      // 0. Hash IDs first (needed for parent key lookup if this is a child embed)
      const hashedChatId = persistenceIndexes?.hashed_chat_id ?? await computeSHA256(embedData.chat_id);
      const hashedMessageId = persistenceIndexes?.hashed_message_id ?? await computeSHA256(embedData.message_id);
      const hashedUserId = persistenceIndexes?.hashed_user_id ?? await computeSHA256(embedData.user_id);
      const hashedEmbedId = await computeSHA256(embedData.embed_id);
      const isLocalOnlyEmbed = options?.localOnly === true;

      let hashedTaskId: string | undefined;
      if (embedData.task_id) {
        hashedTaskId = await computeSHA256(embedData.task_id);
      }

      // 1. Determine embed encryption key (Option A - key inheritance)
      // - Parent embeds: Generate new unique key (or use early-generated key from processing state)
      // - Child embeds: Use parent embed's key (key inheritance)
      // Backend now sends parent_embed_id with child embeds, so we can use it directly
      let embedKey: Uint8Array;
      const isChildEmbed = !!embedData.parent_embed_id;
      const parentEmbedId = embedData.parent_embed_id;

      if (isChildEmbed) {
        // Child embed: Use parent embed's key (key inheritance - Option A)
        console.debug(
          `[ChatSyncService:AI] Child embed detected (parent: ${parentEmbedId}), using parent embed key`,
        );

        // Use exponential backoff retry mechanism since parent might still be processing
        // This handles race conditions where child embed arrives before parent finishes
        const maxRetries = 5;
        const baseDelay = 100; // Start with 100ms
        let parentKey: Uint8Array | null = null;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          parentKey = await embedStore.getEmbedKey(
            parentEmbedId!,
            hashedChatId,
          );

          if (parentKey) {
            if (attempt > 0) {
              console.info(
                `[ChatSyncService:AI] ✅ Parent key found on attempt ${attempt + 1} for child ${embedData.embed_id}`,
              );
            }
            break;
          }

          if (attempt < maxRetries) {
            // Exponential backoff: 100ms, 200ms, 400ms, 800ms, 1600ms (total ~3s max wait)
            const delay = baseDelay * Math.pow(2, attempt);
            console.debug(
              `[ChatSyncService:AI] Parent key not found for child ${embedData.embed_id}, retry ${attempt + 1}/${maxRetries} in ${delay}ms...`,
            );
            await new Promise((resolve) => setTimeout(resolve, delay));
          }
        }

        if (!parentKey) {
          // Log detailed error for debugging
          console.error(
            `[ChatSyncService:AI] ❌ CRITICAL: Failed to get parent embed key after ${maxRetries} retries`,
            {
              childEmbedId: embedData.embed_id,
              parentEmbedId,
              hashedChatId: hashedChatId?.substring(0, 16) + "...",
            },
          );
          throw new Error(
            `Failed to get parent embed key for child embed ${embedData.embed_id} (parent: ${parentEmbedId}) after ${maxRetries} retries`,
          );
        }
        embedKey = parentKey;
        console.debug(
          `[ChatSyncService:AI] Using parent embed key for child embed ${embedData.embed_id}`,
        );

        // CRITICAL: Cache the child embed's key immediately so it's available for decryption
        // This prevents race conditions where the embed is stored but key lookup fails
        embedStore.setEmbedKeyInCache(
          embedData.embed_id,
          embedKey,
          hashedChatId,
        );
        embedStore.setEmbedKeyInCache(embedData.embed_id, embedKey, undefined); // 'master' fallback
        console.debug(
          `[ChatSyncService:AI] Cached inherited key for child embed ${embedData.embed_id}`,
        );
      } else {
        // Parent embed: Use already cached key or derive deterministically from chat key.
        // HKDF(chatKey, embedId) ensures every tab produces the SAME embed key,
        // preventing multi-tab race conditions where different tabs generate different
        // random keys for the same embed (causing permanent key/content mismatch).
        const cachedKey = await embedStore.getEmbedKey(
          embedData.embed_id,
          hashedChatId,
        );
        if (cachedKey) {
          embedKey = cachedKey;
          console.debug(
            `[ChatSyncService:AI] Using existing cached key for finalized parent embed ${embedData.embed_id}`,
          );
        } else {
          // Derive deterministically from chat key — all tabs produce the same result
          const chatKeyForDerivation = await chatKeyManager.getKey(embedData.chat_id);
          if (
            chatKeyForDerivation &&
            (await ensureChatKeySafeForWrite(
              embedData.chat_id,
              chatKeyForDerivation,
              "finalized parent embed key derivation",
            ))
          ) {
            embedKey = await deriveEmbedKeyFromChatKey(chatKeyForDerivation, embedData.embed_id);
            console.debug(
              `[ChatSyncService:AI] Derived embed key (HKDF) for finalized parent embed ${embedData.embed_id}`,
            );
          } else {
            throw new Error(
              `[ChatSyncService:AI] Chat key unavailable or unsafe for HKDF derivation; refusing to persist embed ${embedData.embed_id}`,
            );
          }
        }

        // CRITICAL: Cache the parent embed key immediately after generation/retrieval
        // This ensures the key is available for:
        // 1. Child embeds that may be processed concurrently
        // 2. UI decryption when embedUpdated event is dispatched
        // 3. Any other code that needs the key before IndexedDB storage completes
        embedStore.setEmbedKeyInCache(
          embedData.embed_id,
          embedKey,
          hashedChatId,
        );
        embedStore.setEmbedKeyInCache(embedData.embed_id, embedKey, undefined); // 'master' fallback
        console.debug(
          `[ChatSyncService:AI] ✅ Cached embed key immediately for parent embed ${embedData.embed_id}`,
        );

        // CRITICAL: Pre-cache parent key for all known child embeds
        // This prevents race conditions where child embeds try to get parent key before it's cached
        if (
          embedData.type !== "application" &&
          embedData.type !== "authored_results" &&
          embedData.embed_ids &&
          Array.isArray(embedData.embed_ids) &&
          embedData.embed_ids.length > 0
        ) {
          console.debug(
            `[ChatSyncService:AI] Pre-caching parent key for ${embedData.embed_ids.length} known child embeds`,
          );
          for (const childEmbedId of embedData.embed_ids) {
            embedStore.setEmbedKeyInCache(childEmbedId, embedKey, hashedChatId);
            embedStore.setEmbedKeyInCache(childEmbedId, embedKey, undefined); // 'master' fallback
          }
          console.debug(
            `[ChatSyncService:AI] ✅ Pre-cached parent key for children: ${embedData.embed_ids.join(", ")}`,
          );
        }
      }

      // A typed recovery may have committed this exact finished version while
      // this ordinary event waited for the lease. Reuse its authenticated
      // canonical ciphertext and wrappers, including an advanced head, before
      // any new IV, local replacement, or pending server operation is created.
      if (!isLocalOnlyEmbed && hasAcknowledgedRecoveredEmbed(
        canonicalLease, embedData.chat_id, embedData.version_number ?? 1,
      )) {
        const chatKeyForReuse = chatKeyManager.getKeySync(embedData.chat_id)
          || await chatKeyManager.getKey(embedData.chat_id);
        if (!chatKeyForReuse || !(await ensureChatKeySafeForWrite(
          embedData.chat_id, chatKeyForReuse, "acknowledged embed recovery reuse",
        ))) throw new Error("Recovered embed chat key was unavailable for canonical reuse.");
        const { reuseAcknowledgedRecoveredEmbed } = await import("./chatSyncServiceHandlersRecovery");
        if (await reuseAcknowledgedRecoveredEmbed(
          canonicalLease, embedData, embedKey, chatKeyForReuse,
        )) {
          serviceInstance.dispatchEvent(new CustomEvent("embedUpdated", {
            detail: { embed_id: embedData.embed_id, type: embedData.type,
              chat_id: embedData.chat_id, message_id: embedData.message_id,
              task_id: embedData.task_id,
              status: embedData.status, version_number: embedData.version_number ?? 1,
              child_embed_ids: embedData.embed_ids, isProcessing: false },
          }));
          return;
        }
      }

      // 2. Encrypt content with embed_key
      const encryptedContent = await encryptWithEmbedKey(
        embedData.content,
        embedKey,
      );
      if (!encryptedContent) {
        throw new Error("Failed to encrypt embed content with embed_key");
      }

      // 3. Encrypt type with embed_key
      const encryptedType = await encryptWithEmbedKey(embedData.type, embedKey);
      if (!encryptedType) {
        throw new Error("Failed to encrypt embed type with embed_key");
      }

      // 4. Encrypt text preview if present
      let encryptedTextPreview: string | undefined;
      if (embedData.text_preview) {
        const encrypted = await encryptWithEmbedKey(
          embedData.text_preview,
          embedKey,
        );
        if (encrypted) {
          encryptedTextPreview = encrypted;
        }
      }

      // 3. Create key wrappers for offline sharing support (ONLY for parent embeds)
      // Child embeds inherit the parent's key, so they don't need their own wrappers
      // Master key wrapper: AES(embed_key, master_key) - for owner's cross-chat access
      // Chat key wrapper: AES(embed_key, chat_key) - for shared chat access
      let wrappedMasterKey: string | null = null;
      let wrappedChatKey: string | null = null;

      if (!isChildEmbed) {
        // Only create key wrappers for parent embeds
        if (!isLocalOnlyEmbed) {
          wrappedMasterKey = await wrapEmbedKeyWithMasterKey(embedKey);
          if (!wrappedMasterKey) {
            throw new Error("Failed to wrap embed_key with master key");
          }
        }

        // CRITICAL: Use getChatKey (NOT getOrGenerateChatKey) to prevent silently
        // generating a random throwaway key when the chat key is transiently absent
        // from the in-memory cache. This race condition occurs on brand-new chats when
        // multiple embeds finalize concurrently before the chat key is loaded into cache.
        // Throwing here is safe: the embed is simply not stored in IDB, and the renderer's
        // _decryptionFailed recovery path will re-request it from the server once the
        // chat key is warmed up. A silent wrong-key-wrap permanently corrupts the embed
        // (AES-GCM auth tag fails on every future reload because the stored wrapped key
        // was encrypted with the wrong key — decryption always returns null).
        // See: chatSyncServiceHandlersChatUpdates.ts:625 for the identical guard on messages.
        const chatKey = await chatKeyManager.getKey(embedData.chat_id);
        if (!chatKey) {
          throw new Error(
            `[ChatSyncService:AI] Chat key not in cache for chat ${embedData.chat_id} — ` +
              `refusing to generate throwaway key. Embed ${embedData.embed_id} will be ` +
              `re-requested by the renderer after the chat key is available.`,
          );
        }
        if (
          !(await ensureChatKeySafeForWrite(
            embedData.chat_id,
            chatKey,
            "finalized parent embed key wrapping",
          ))
        ) {
          throw new Error(
            `[ChatSyncService:AI] Unsafe chat key for embed ${embedData.embed_id}; refusing Directus storage.`,
          );
        }
        wrappedChatKey = await wrapEmbedKeyWithChatKey(embedKey, chatKey);

        console.debug(
          `[ChatSyncService:AI] Created key wrappers for parent embed ${embedData.embed_id}`,
        );
      } else {
        console.debug(
          `[ChatSyncService:AI] Skipping key wrapper creation for child embed ${embedData.embed_id} (uses parent key)`,
        );
      }

      // 7. Store encrypted embed locally in IndexedDB
      // This uses putEncrypted() since content is already encrypted with embed_key
      // CRITICAL: Pass plaintext content to extract app_id/skill_id metadata BEFORE encryption
      // This avoids needing to decrypt later when embed keys might not be available yet
      const embedRef = `embed:${embedData.embed_id}`;
      // Extract metadata from plaintext content (best effort)
      let preExtractedMetadata:
        | { app_id?: string; skill_id?: string }
        | undefined;
      let pendingEmbedRefRegistration:
        | { embedRef: string; appId: string | null }
        | undefined;
      try {
        const decoded = await decodeToonContentSafe(embedData.content);
        if (decoded && typeof decoded === "object" && decoded !== null) {
          const decodedObj = decoded as Record<string, unknown>;
          // CRITICAL: For child embeds (e.g. image_result from images/search),
          // the TOON content has the parent's skill_id ("search"), NOT the child type.
          // The server now sends the correct skill_id (= child type, e.g. "image_result")
          // in the WebSocket payload top-level. Prefer that over the TOON content.
          preExtractedMetadata = {
            app_id:
              typeof embedData.app_id === "string"
                ? embedData.app_id
                : typeof decodedObj.app_id === "string"
                  ? decodedObj.app_id
                  : undefined,
            skill_id:
              typeof embedData.skill_id === "string"
                ? embedData.skill_id
                : typeof decodedObj.skill_id === "string"
                  ? decodedObj.skill_id
                  : undefined,
          };
          console.debug(
            "[ChatSyncService:AI] Pre-extracted app metadata from plaintext:",
            preExtractedMetadata,
            "payload skill_id override:",
            embedData.skill_id,
          );

          // Capture embed_ref → embed_id metadata for inline embed link resolution.
          // embed_ref is a short descriptive slug (e.g. "ryanair-0600-k8D") generated
          // by the backend and stored ONLY inside the encrypted TOON content — it never
          // appears as an unencrypted field anywhere (zero-knowledge compliance).
          // We extract it here during the brief window when plaintext TOON is available,
          // then register it after persistence so subscribers can read finalized data.
          // Also store appId so parse_message.ts can colour the badge gradient immediately.
          if (
            typeof decodedObj.embed_ref === "string" &&
            decodedObj.embed_ref
          ) {
            const refAppId =
              typeof decodedObj.app_id === "string"
                ? decodedObj.app_id
                : (preExtractedMetadata?.app_id ?? null);
            pendingEmbedRefRegistration = {
              embedRef: decodedObj.embed_ref,
              appId: refAppId,
            };
          }
        }
      } catch (metaErr) {
        console.debug(
          "[ChatSyncService:AI] Failed to pre-extract app metadata:",
          metaErr,
        );
      }
      const encryptedEmbedForStorage = {
        embed_id: embedData.embed_id,
        encrypted_type: encryptedType,
        encrypted_content: encryptedContent,
        encrypted_text_preview: encryptedTextPreview,
        status: embedData.status,
        hashed_chat_id: hashedChatId,
        hashed_message_id: hashedMessageId,
        hashed_user_id: hashedUserId,
        hashed_task_id: hashedTaskId,
        embed_ids: embedData.embed_ids,
        parent_embed_id: parentEmbedId || embedData.parent_embed_id, // Use detected parent_embed_id if found
        version_number: embedData.version_number ?? 1,
        file_path: embedData.file_path,
        content_hash: embedData.content_hash,
        text_length_chars: embedData.text_length_chars,
        is_private: embedData.is_private ?? false,
        is_shared: embedData.is_shared ?? false,
        createdAt: embedData.createdAt,
        updatedAt: embedData.updatedAt,
      };

      // Pass plaintext content to extract app_id/skill_id metadata
      await embedStore.putEncrypted(
        embedRef,
        encryptedEmbedForStorage,
        embedData.type as EmbedType,
        embedData.content,
        preExtractedMetadata,
        {
          skipEmbedRefRegistration: true,
          deferChildEmbedRefRegistration: true,
        },
      );
      if (pendingEmbedRefRegistration) {
        embedStore.registerEmbedRef(
          pendingEmbedRefRegistration.embedRef,
          embedData.embed_id,
          pendingEmbedRefRegistration.appId,
          embedData.type,
          preExtractedMetadata?.skill_id ?? null,
        );
        console.debug(
          `[ChatSyncService:AI] Registered embed_ref "${pendingEmbedRefRegistration.embedRef}" → ${embedData.embed_id} after storage (appId: ${pendingEmbedRefRegistration.appId})`,
        );
      }
      console.info(
        `[ChatSyncService:AI] Stored encrypted embed ${embedData.embed_id} in local IndexedDB`,
      );

      // 8. Store embed keys locally in IndexedDB (ONLY for parent embeds)
      // Child embeds don't have their own key wrappers - they use the parent's key
      if (!isChildEmbed && wrappedChatKey) {
        const now = Math.floor(Date.now() / 1000);
        const embedKeysForStorage = [
          ...(wrappedMasterKey ? [{
            hashed_embed_id: hashedEmbedId,
            key_type: "master" as const,
            hashed_chat_id: null,
            encrypted_embed_key: wrappedMasterKey,
            hashed_user_id: hashedUserId,
            created_at: now,
          }] : []),
          {
            hashed_embed_id: hashedEmbedId,
            key_type: "chat" as const,
            hashed_chat_id: hashedChatId,
            encrypted_embed_key: wrappedChatKey,
            hashed_user_id: hashedUserId,
            created_at: now,
          },
        ];

        await embedStore.storeEmbedKeys(embedKeysForStorage);
        console.info(
          `[ChatSyncService:AI] Stored key wrappers for parent embed ${embedData.embed_id} locally`,
        );
      } else if (isChildEmbed) {
        console.debug(
          `[ChatSyncService:AI] Skipping key wrapper storage for child embed ${embedData.embed_id} (uses parent key)`,
        );
      }

      // 9. Send encrypted embed to server for Directus storage
      // CRITICAL: Use snake_case for Directus fields and normalized Unix seconds
      const nowSeconds = Math.floor(Date.now() / 1000);
      const storePayload: import("../types/chat").StoreEmbedPayload = {
        embed_id: embedData.embed_id,
        ...(preExtractedMetadata?.app_id ? { app_id: preExtractedMetadata.app_id } : {}),
        ...(preExtractedMetadata?.skill_id ? { skill_id: preExtractedMetadata.skill_id } : {}),
        chat_id: embedData.chat_id,
        team_id: (await chatDB.getChat(embedData.chat_id))?.team_id ?? null,
        encrypted_type: encryptedType,
        encrypted_content: encryptedContent,
        encrypted_text_preview: encryptedTextPreview,
        status: embedData.status,
        hashed_chat_id: hashedChatId,
        hashed_message_id: hashedMessageId,
        hashed_task_id: hashedTaskId,
        hashed_user_id: hashedUserId,
        embed_ids: embedData.embed_ids,
        parent_embed_id: parentEmbedId || embedData.parent_embed_id, // Use detected parent_embed_id if found
        version_number: embedData.version_number ?? 1,
        file_path: embedData.file_path,
        content_hash: embedData.content_hash,
        text_length_chars: embedData.text_length_chars,
        is_private: embedData.is_private ?? false,
        is_shared: embedData.is_shared ?? false,
        created_at: normalizeToUnixSeconds(embedData.createdAt, nowSeconds),
        updated_at: normalizeToUnixSeconds(embedData.updatedAt, nowSeconds),
      };
      const embedKeysPayload = !isChildEmbed && wrappedMasterKey && wrappedChatKey ? { keys: [
        { hashed_embed_id: hashedEmbedId, key_type: "master" as const, hashed_chat_id: null,
          encrypted_embed_key: wrappedMasterKey, hashed_user_id: hashedUserId, created_at: nowSeconds },
        { hashed_embed_id: hashedEmbedId, key_type: "chat" as const, hashed_chat_id: hashedChatId,
          encrypted_embed_key: wrappedChatKey, hashed_user_id: hashedUserId, created_at: nowSeconds },
      ] } : undefined;

      if (!isLocalOnlyEmbed) {
        const sendersModule = await import("./chatSyncServiceSenders");
        const sendStoreFunction =
          sendersModule.sendStoreEmbedImpl ||
          (
            sendersModule as {
              default?: {
                sendStoreEmbedImpl?: typeof sendersModule.sendStoreEmbedImpl;
              };
            }
          ).default?.sendStoreEmbedImpl;

        if (typeof sendStoreFunction !== "function") {
          throw new Error("sendStoreEmbedImpl function not found");
        }

        const durableHead = await sendStoreFunction(
          serviceInstance, storePayload, embedKeysPayload, canonicalLease, "stream-completion",
        );
        if (durableHead) {
          console.info(`[ChatSyncService:AI] Stored encrypted embed ${embedData.embed_id} in Directus`);
        } else {
          console.debug(`[ChatSyncService:AI] Queued encrypted embed ${embedData.embed_id} for canonical recovery`);
        }

        await persistClientEncryptedEmbedDiffRows(
          serviceInstance,
          embedData,
          embedKey,
          hashedUserId,
          !isChildEmbed && Number(embedData.version_number ?? 1) > 1,
          durableHead,
        );

        // Parent wrappers travel with the head in the durable sender queue.
        if (isChildEmbed) {
          console.debug(
            `[ChatSyncService:AI] Skipping key wrapper sending for child embed ${embedData.embed_id} (uses parent key)`,
          );
        }
        if (durableHead && !isChildEmbed && preExtractedMetadata?.app_id && preExtractedMetadata?.skill_id) {
          // Also project a legacy root when it is re-synced on a device that
          // never had its local Apps catalog backfilled. The endpoint verifies
          // the persisted embed's chat and selected account before indexing.
          const syncedChat = await chatDB.getChat(embedData.chat_id);
          void import("./appsWorkspaceResultsService")
            .then(({ indexSyncedAppsEmbed }) => indexSyncedAppsEmbed(
              embedData.embed_id, embedData.chat_id,
              preExtractedMetadata!.app_id!, preExtractedMetadata!.skill_id!,
              syncedChat?.team_id ?? null,
            )).catch(() => {});
        }
      } else {
        console.info(
          `[ChatSyncService:AI] Kept embed ${embedData.embed_id} encrypted in local storage only`,
        );
      }

      // 11. SAFETY FALLBACK: Re-cache parent key for children at the end
      // NOTE: Primary key caching now happens early (right after key generation) to prevent race conditions.
      // This fallback ensures keys are cached even if the early caching was somehow missed,
      // or if new child embed IDs were discovered during processing.
      if (
        !isChildEmbed &&
        embedData.type !== "application" &&
        embedData.type !== "authored_results" &&
        embedData.embed_ids &&
        Array.isArray(embedData.embed_ids) &&
        embedData.embed_ids.length > 0
      ) {
        console.debug(
          `[ChatSyncService:AI] [FALLBACK] Re-caching parent key for ${embedData.embed_ids.length} child embeds (safety measure)`,
        );
        for (const childEmbedId of embedData.embed_ids) {
          embedStore.setEmbedKeyInCache(childEmbedId, embedKey, hashedChatId);
          embedStore.setEmbedKeyInCache(childEmbedId, embedKey, undefined); // 'master' fallback
        }
      }

      // 12. Dispatch event for UI to refresh from stored data
      console.debug(
        `[ChatSyncService:AI] 📤 Dispatching embedUpdated event for embed ${embedData.embed_id}`,
        {
          embed_id: embedData.embed_id,
          status: embedData.status,
          chat_id: embedData.chat_id,
        },
      );
      serviceInstance.dispatchEvent(
        new CustomEvent("embedUpdated", {
          detail: {
            embed_id: embedData.embed_id,
            type: embedData.type,
            chat_id: embedData.chat_id,
            message_id: embedData.message_id,
            task_id: embedData.task_id,
            status: embedData.status,
            version_number: embedData.version_number ?? 1,
            child_embed_ids: embedData.embed_ids,
            isProcessing: false,
          },
        }),
      );
      });
    }
  } catch (error) {
    // If a finalized embed failed anywhere after being marked as processed,
    // allow the next send_embed_data/request_embed retry to process it again.
    // Without this, a transient failure (for example chat-key cache race while
    // wrapping key_type='chat') can permanently skip key-wrapper persistence.
    unmarkEmbedAsProcessed(embedData.embed_id);

    // Key-not-in-cache is an expected transient race during embed finalization —
    // the renderer's stale-recovery path re-requests the embed once the chat key
    // loads, so this is a warning, not an error. Genuine failures stay at error.
    const isKeyRace =
      error instanceof Error &&
      error.message.includes("Chat key not in cache");
    const logFn = isKeyRace ? console.warn : console.error;
    logFn(
      `[ChatSyncService:AI] Error handling send_embed_data for embed ${embedData.embed_id}:`,
      error,
    );

    // CRITICAL FIX: Still dispatch embedUpdated so the UI transitions out of "processing".
    // Without this, a transient failure (chat-key race, encryption error) leaves the embed
    // stuck at "processing" forever — the WebSocket event was consumed and won't be re-sent.
    // The stale-recovery timer in UnifiedEmbedPreview will re-request from the server later,
    // but updating the UI status immediately prevents the infinite shimmer.
    if (embedData.status && embedData.status !== "processing") {
      serviceInstance.dispatchEvent(
        new CustomEvent("embedUpdated", {
          detail: {
            embed_id: embedData.embed_id,
            type: embedData.type,
            chat_id: embedData.chat_id,
            message_id: embedData.message_id,
            task_id: embedData.task_id,
            status: embedData.status,
            child_embed_ids: embedData.embed_ids,
            isProcessing: false,
          },
        }),
      );
    }
  }
}

/**
 * Handles a real-time preprocessing step event from the backend.
 *
 * The backend emits one event per preprocessing step (title_generated, mate_selected,
 * model_selected) immediately after the single preprocessing LLM call resolves.
 * Events arrive in a burst. The frontend accumulates non-skipped steps into the
 * processing overlay as completed step cards, while the spinner advances to the next step.
 *
 * Skipped steps (skipped=true) are silently ignored — no card is rendered for them.
 *
 * This handler dispatches a global CustomEvent "preprocessingStep" that ActiveChat.svelte
 * listens for to update processingPhase.completedSteps.
 *
 * @param payload - The preprocessing step payload from the WebSocket event.
 */
export function handlePreprocessingStepImpl(
  _serviceInstance: ChatSynchronizationService,
  payload: PreprocessorStepResult,
): void {
  console.debug("[ChatSyncService:AI] Received 'preprocessing_step':", payload);

  // Dispatch a global custom event so ActiveChat.svelte (and any other subscriber)
  // can update the processing overlay with the new completed step card.
  window.dispatchEvent(
    new CustomEvent("preprocessingStep", {
      detail: payload,
    }),
  );

  // When a non-skipped step arrives that updates chat metadata (title or mate/category),
  // also fire localChatListChanged so ActiveChat.svelte refreshes currentChat from the
  // local DB. This updates the active chat header (title, category icon) as each step
  // arrives rather than waiting for the full ai_task_initiated flow.
  if (
    !payload.skipped &&
    payload.chat_id &&
    (payload.step === "title_generated" || payload.step === "mate_selected")
  ) {
    window.dispatchEvent(
      new CustomEvent("localChatListChanged", {
        detail: { reason: "preprocessing_step", chatId: payload.chat_id },
      }),
    );
    console.debug(
      "[ChatSyncService:AI] Fired localChatListChanged for chat preview refresh after step:",
      payload.step,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Daily Inspiration
// ─────────────────────────────────────────────────────────────────────────────

const RECENT_DAILY_INSPIRATION_SIGNATURE_LIMIT = 20;
const recentDailyInspirationSignatures: string[] = [];
const recentDailyInspirationSignatureSet = new Set<string>();

function getDailyInspirationPayloadSignature(payload: {
  inspirations: import("../stores/dailyInspirationStore").DailyInspiration[];
  user_id: string;
}): string {
  return [
    payload.user_id,
    ...payload.inspirations.map(
      (inspiration) =>
        `${inspiration.inspiration_id}:${inspiration.generated_at}:${inspiration.content_type}`,
    ),
  ].join("|");
}

function rememberDailyInspirationPayload(signature: string): boolean {
  if (recentDailyInspirationSignatureSet.has(signature)) return false;
  recentDailyInspirationSignatureSet.add(signature);
  recentDailyInspirationSignatures.push(signature);
  while (
    recentDailyInspirationSignatures.length >
    RECENT_DAILY_INSPIRATION_SIGNATURE_LIMIT
  ) {
    const oldest = recentDailyInspirationSignatures.shift();
    if (oldest) recentDailyInspirationSignatureSet.delete(oldest);
  }
  return true;
}

function sendDailyInspirationReceivedAck(): void {
  webSocketService
    .sendMessage("daily_inspiration_received", {})
    .then(() => {
      console.debug(
        "[ChatSyncService:AI] Sent daily_inspiration_received ACK to server",
      );
    })
    .catch((ackErr) => {
      // Non-fatal: if the ACK fails the server will re-deliver on next connect
      console.warn(
        "[ChatSyncService:AI] Failed to send daily_inspiration_received ACK (non-fatal):",
        ackErr,
      );
    });
}

/**
 * Handle the `daily_inspiration` WebSocket event.
 *
 * Payload shape (from backend):
 *   { inspirations: DailyInspiration[], user_id: string }
 *
 * The backend sends this event:
 *   - On WebSocket connect (pending delivery queue) — if inspirations were
 *     generated while the user was offline
 *   - After background Celery generation completes (real-time push)
 *
 * PERSISTENCE FLOW:
 *   1. Set inspirations in Svelte store immediately (for instant UI update)
 *   2. Send ACK to server to clear Redis pending queue
 *   3. Encrypt and save to IndexedDB (survives page reload)
 *   4. Sync encrypted blobs to Directus API (survives re-login / new device)
 *
 * Steps 3 and 4 are asynchronous and non-blocking — the banner shows
 * immediately while persistence happens in the background.
 */
export function handleDailyInspirationImpl(
  _serviceInstance: import("./chatSyncService").ChatSynchronizationService,
  payload: {
    inspirations: import("../stores/dailyInspirationStore").DailyInspiration[];
    user_id: string;
  },
): void {
  console.info("[ChatSyncService:AI] Received daily_inspiration event:", {
    count: payload?.inspirations?.length ?? 0,
    user_id: payload?.user_id,
  });

  if (!payload?.inspirations || !Array.isArray(payload.inspirations)) {
    console.error(
      "[ChatSyncService:AI] Invalid daily_inspiration payload — missing 'inspirations' array:",
      payload,
    );
    return;
  }

  if (payload.inspirations.length === 0) {
    console.warn(
      "[ChatSyncService:AI] Received empty daily_inspiration list — skipping store update",
    );
    return;
  }

  const payloadSignature = getDailyInspirationPayloadSignature(payload);
  if (!rememberDailyInspirationPayload(payloadSignature)) {
    console.debug(
      "[ChatSyncService:AI] Duplicate daily_inspiration event ignored:",
      { count: payload.inspirations.length, user_id: payload.user_id },
    );
    sendDailyInspirationReceivedAck();
    return;
  }

  // Lazily import the store to avoid circular dependencies.
  Promise.all([
    import("../stores/dailyInspirationStore"),
    import("./dailyInspirationDB"),
  ])
    .then(async ([{ dailyInspirationStore, hasCompleteAuthenticatedDailySet }, dailyInspirationDB]) => {
      if (!hasCompleteAuthenticatedDailySet(payload.inspirations)) {
        console.warn(
          "[ChatSyncService:AI] Rejected incomplete daily inspiration set:",
          payload.inspirations.length,
        );
        sendDailyInspirationReceivedAck();
        return;
      }

      // 1. Update the Svelte store immediately so the banner appears at once.
      //    Mark as personalized so public defaults can never overwrite this data.
      dailyInspirationStore.setInspirations(payload.inspirations, {
        personalized: true,
      });
      console.debug(
        "[ChatSyncService:AI] Daily inspirations loaded into store:",
        payload.inspirations.length,
      );

      // 2. Send ACK to the server so it can clear the pending Redis queue.
      //    We send the ACK NOW (not after persistence) so the server clears its
      //    queue immediately. Persistence to IndexedDB/Directus takes over as the
      //    durable storage source.
      sendDailyInspirationReceivedAck();

      // 3 & 4. Persist inspirations to IndexedDB + Directus API (non-blocking)
      // Run in background so UI is never blocked by encryption or network calls.
      persistInspirations(
        payload.inspirations,
        dailyInspirationDB,
        _serviceInstance,
        payload.user_id,
      ).catch((persistErr) => {
        console.error(
          "[ChatSyncService:AI] Background persistence of inspirations failed:",
          persistErr,
        );
      });
    })
    .catch((err) => {
      console.error(
        "[ChatSyncService:AI] Failed to import stores/modules for daily inspiration:",
        err,
      );
    });
}

/**
 * Persist personalised inspirations to IndexedDB and then sync to the API.
 *
 * Called asynchronously from handleDailyInspirationImpl so it does not block
 * the store update or the ACK.
 */
async function persistInspirations(
  inspirations: import("../stores/dailyInspirationStore").DailyInspiration[],
  dailyInspirationDB: typeof import("./dailyInspirationDB"),
  serviceInstance: import("./chatSyncService").ChatSynchronizationService,
  userId: string,
): Promise<void> {
  const storedRecords: import("./dailyInspirationDB").StoredDailyInspiration[] =
    [];

  // Lazily import all modules needed for embed creation, encryption, and server sync
  const [
    { dailyInspirationStore },
    { embedStore },
    { encode: toonEncode },
    { generateUUID, computeSHA256 },
    sendersModule,
  ] = await Promise.all([
    import("../stores/dailyInspirationStore"),
    import("./embedStore"),
    import("@toon-format/toon"),
    import("../message_parsing/utils"),
    import("./chatSyncServiceSenders"),
  ]);

  // Pre-compute hashed user ID (used for all embeds in this batch)
  const hashedUserId = await computeSHA256(userId);

  for (const inspiration of inspirations) {
    // ── 1. Create a video embed in EmbedStore if this inspiration has a video
    //       and we haven't already stored one for it.
    //       This ensures the embed is available for fullscreen preview before
    //       the user starts a chat (clicking the thumbnail should open the video
    //       without creating a chat first).
    //       The embed is also encrypted and persisted to Directus via the
    //       store_embed WebSocket event so it syncs across devices.
    let resolvedEmbedId = inspiration.embed_id ?? null;

    if (inspiration.video?.youtube_id && !resolvedEmbedId) {
      try {
        const video = inspiration.video;
        const videoUrl = `https://www.youtube.com/watch?v=${video.youtube_id}`;
        const embedId = generateUUID();

        let durationFormatted: string | null = null;
        if (video.duration_seconds != null) {
          const mins = Math.floor(video.duration_seconds / 60);
          const secs = video.duration_seconds % 60;
          durationFormatted = `${mins}:${secs.toString().padStart(2, "0")}`;
        }

        const embedContent = {
          url: videoUrl,
          video_id: video.youtube_id,
          title: video.title || null,
          description: null,
          channel_name: video.channel_name || null,
          channel_id: null,
          channel_thumbnail: null,
          thumbnail: video.thumbnail_url || null,
          duration_seconds: video.duration_seconds ?? null,
          duration_formatted: durationFormatted,
          view_count: video.view_count ?? null,
          like_count: null,
          published_at: video.published_at || null,
          fetched_at: new Date().toISOString(),
        };

        let toonContent: string;
        try {
          toonContent = toonEncode(embedContent);
        } catch {
          toonContent = JSON.stringify(embedContent);
        }

        const nowMs = Date.now();
        const embedType = "video";
        const textPreview = video.title || "YouTube Video";

        // ── 1a. Store locally in IndexedDB (master-key encrypted, for immediate UI access)
        await embedStore.put(
          `embed:${embedId}`,
          {
            embed_id: embedId,
            type: embedType,
            status: "finished",
            content: toonContent,
            text_preview: textPreview,
            createdAt: nowMs,
            updatedAt: nowMs,
          },
          "videos-video",
        );

        resolvedEmbedId = embedId;

        // Update the Svelte store so DailyInspirationBanner can use the real embed_id
        dailyInspirationStore.setEmbedId(inspiration.inspiration_id, embedId);

        console.debug(
          "[ChatSyncService:AI] Pre-stored inspiration video embed:",
          embedId,
          "for inspiration:",
          inspiration.inspiration_id,
        );

        // ── 1b. Encrypt with embed key and persist to Directus via store_embed
        //        This makes the embed available on other devices and survives
        //        browser data clearing.
        try {
          // Generate a new embed key for this embed
          const embedKey = generateEmbedKey();

          // Encrypt content, type, and text preview with the embed key
          const encryptedContent = await encryptWithEmbedKey(
            toonContent,
            embedKey,
          );
          if (!encryptedContent) {
            throw new Error("Failed to encrypt embed content with embed_key");
          }

          const encryptedType = await encryptWithEmbedKey(embedType, embedKey);
          if (!encryptedType) {
            throw new Error("Failed to encrypt embed type with embed_key");
          }

          let encryptedTextPreview: string | undefined;
          const encTextPrev = await encryptWithEmbedKey(textPreview, embedKey);
          if (encTextPrev) {
            encryptedTextPreview = encTextPrev;
          }

          // Create master key wrapper (no chat key wrapper since there's no chat yet)
          const wrappedMasterKey = await wrapEmbedKeyWithMasterKey(embedKey);
          if (!wrappedMasterKey) {
            throw new Error("Failed to wrap embed_key with master key");
          }

          // Cache the embed key for local decryption
          embedStore.setEmbedKeyInCache(embedId, embedKey, undefined);

          // Hash the embed ID for the key wrapper
          const hashedEmbedId = await computeSHA256(embedId);

          // Use the inspiration_id as a placeholder for hashed_chat_id (no chat exists yet;
          // the embed will be associated with a chat when the user opens the inspiration)
          const hashedInspId = await computeSHA256(inspiration.inspiration_id);

          // Store embed key wrappers locally in IndexedDB
          const nowSeconds = Math.floor(Date.now() / 1000);
          const embedKeysForStorage = [
            {
              hashed_embed_id: hashedEmbedId,
              key_type: "master" as const,
              hashed_chat_id: null,
              encrypted_embed_key: wrappedMasterKey,
              hashed_user_id: hashedUserId,
              created_at: nowSeconds,
            },
          ];
          await embedStore.storeEmbedKeys(embedKeysForStorage);

          // Build the store_embed payload and send to server
          const storePayload: import("../types/chat").StoreEmbedPayload = {
            embed_id: embedId,
            encrypted_type: encryptedType,
            encrypted_content: encryptedContent,
            encrypted_text_preview: encryptedTextPreview,
            status: "finished",
            hashed_chat_id: hashedInspId, // placeholder — no chat yet
            hashed_message_id: hashedInspId, // placeholder — no message yet
            hashed_user_id: hashedUserId,
            is_private: false,
            is_shared: false,
            created_at: Math.floor(nowMs / 1000),
            updated_at: Math.floor(nowMs / 1000),
          };

          await sendersModule.sendStoreEmbedImpl(serviceInstance, storePayload, {
            keys: embedKeysForStorage,
          });

          console.info(
            `[ChatSyncService:AI] ✅ Persisted inspiration embed ${embedId} to Directus (encrypted + key wrappers)`,
          );
        } catch (syncErr) {
          // Non-fatal: embed is already stored locally; server sync can be retried
          console.error(
            `[ChatSyncService:AI] Failed to sync inspiration embed ${embedId} to Directus (non-fatal):`,
            syncErr,
          );
        }
      } catch (embedErr) {
        console.error(
          "[ChatSyncService:AI] Failed to pre-store inspiration embed (non-fatal):",
          embedErr,
        );
        // Non-fatal — fallback to ephemeral preview on click
      }
    }

    // ── 2. Persist inspiration metadata (with the resolved embed_id) to IndexedDB
    const inspirationWithEmbed = resolvedEmbedId
      ? { ...inspiration, embed_id: resolvedEmbedId }
      : inspiration;

    const assistantResponse =
      inspiration.assistant_response ?? inspiration.phrase;

    const record = await dailyInspirationDB.saveInspirationToIndexedDB(
      inspirationWithEmbed,
      assistantResponse,
    );

    if (record) {
      storedRecords.push(record);
      console.debug(
        "[ChatSyncService:AI] Persisted inspiration to IndexedDB:",
        inspiration.inspiration_id,
      );
    } else {
      console.warn(
        "[ChatSyncService:AI] Failed to persist inspiration to IndexedDB:",
        inspiration.inspiration_id,
      );
    }
  }

  // Sync to Directus API (so cross-device / re-login works)
  if (storedRecords.length > 0) {
    await dailyInspirationDB.syncInspirationsToAPI(storedRecords);
  }
}

/**
 * Handle an `inspiration_opened` broadcast from the server.
 *
 * When the user opens a Daily Inspiration chat on **another device**, the
 * REST endpoint `mark_inspiration_opened` broadcasts this event to ALL of the
 * user's connected devices (it has no device context to exclude the sender).
 * This handler therefore guards against double-processing by checking whether
 * the inspiration is already marked as opened in the local store before
 * touching IndexedDB.
 *
 * Steps:
 * 1. Guard: if already opened in memory, skip (self-echo from the device that
 *    triggered the REST call).
 * 2. Update in-memory `dailyInspirationStore` so the carousel re-renders.
 * 3. Persist to IndexedDB so the flag survives a page reload.
 *
 * NOTE: We deliberately do NOT call `markInspirationOpenedOnAPI` here — that
 * would create an infinite loop (REST → broadcast → REST → …).
 */
export function handleInspirationOpenedImpl(
  _serviceInstance: import("./chatSyncService").ChatSynchronizationService,
  payload: { inspiration_id: string; opened_chat_id: string },
): void {
  if (!payload?.inspiration_id) {
    console.warn(
      "[ChatSyncService:AI] inspiration_opened event missing inspiration_id — ignoring",
      payload,
    );
    return;
  }

  const { inspiration_id, opened_chat_id } = payload;

  console.debug(
    `[ChatSyncService:AI] Received inspiration_opened broadcast: ${inspiration_id} → chat ${opened_chat_id}`,
  );

  Promise.all([
    import("../stores/dailyInspirationStore"),
    import("./dailyInspirationDB"),
    import("svelte/store"),
  ])
    .then(async ([{ dailyInspirationStore }, dailyInspirationDB, { get }]) => {
      // Guard against self-echo: if this device already marked this inspiration
      // as opened (because it was the one that triggered the REST call), skip.
      const state = get(dailyInspirationStore);
      const existing = state.inspirations.find(
        (i) => i.inspiration_id === inspiration_id,
      );
      if (existing?.is_opened) {
        console.debug(
          `[ChatSyncService:AI] inspiration_opened: already opened locally — skipping (self-echo guard)`,
        );
        return;
      }

      // Update in-memory store so the carousel immediately reflects the change
      dailyInspirationStore.markOpened(inspiration_id, opened_chat_id);
      console.debug(
        `[ChatSyncService:AI] inspiration_opened: updated in-memory store for ${inspiration_id}`,
      );

      // Persist to IndexedDB (non-fatal if record not found — may be a default inspiration)
      await dailyInspirationDB.markInspirationOpenedInIndexedDB(
        inspiration_id,
        opened_chat_id,
      );
      console.debug(
        `[ChatSyncService:AI] inspiration_opened: persisted to IndexedDB for ${inspiration_id}`,
      );
    })
    .catch((err) => {
      console.error(
        "[ChatSyncService:AI] Failed to handle inspiration_opened broadcast:",
        err,
      );
    });
}

// ─────────────────────────────────────────────────────────────────────────────
// Chat Compression Events
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Handles 'chat_compression_started' WebSocket event.
 *
 * Published by the AI worker when chat history exceeds the compression threshold.
 * Dispatches a global event for ActiveChat.svelte to show the "Compressing chat..."
 * shimmer indicator.
 */
export function handleChatCompressionStartedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { chat_id: string; task_id: string },
): void {
  console.debug(
    "[ChatSyncService:AI] Received 'chat_compression_started' for chat",
    payload.chat_id,
  );

  serviceInstance.dispatchEvent(
    new CustomEvent("chatCompressionStarted", { detail: payload }),
  );
}

/**
 * Handles 'chat_compression_completed' WebSocket event.
 *
 * Published by the AI worker when compression finishes (success or error).
 * Dispatches a global event for ActiveChat.svelte to clear the compression
 * indicator and proceed with the normal processing flow.
 */
export function handleChatCompressionCompletedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    chat_id: string;
    task_id: string;
    compressed_message_count?: number;
    summary_token_estimate?: number;
    compressed_up_to_timestamp?: number;
    compressed_up_to_message_id?: string;
    covered_message_ids?: string[] | null;
    summary_message_id?: string;
    summary_content?: string;
    error?: string;
  },
): void {
  if (payload.error) {
    console.warn(
      "[ChatSyncService:AI] Chat compression failed for chat",
      payload.chat_id,
      ":",
      payload.error,
    );
  } else {
    console.debug(
      "[ChatSyncService:AI] Chat compression completed for chat",
      payload.chat_id,
      `(${payload.compressed_message_count} messages compressed)`,
    );
  }

  serviceInstance.dispatchEvent(
    new CustomEvent("chatCompressionCompleted", { detail: payload }),
  );

  if (!payload.error && payload.summary_content && payload.summary_message_id) {
    void persistClientEncryptedCompressionCheckpoint(payload);
  }
}

export async function persistClientEncryptedCompressionCheckpoint(payload: {
  chat_id: string;
  task_id: string;
  compressed_message_count?: number;
  summary_token_estimate?: number;
  compressed_up_to_timestamp?: number;
  compressed_up_to_message_id?: string;
  covered_message_ids?: string[] | null;
  summary_message_id?: string;
  summary_content?: string;
}, awaitStoredBy?: ChatSynchronizationService): Promise<void> {
  if (!payload.summary_content || !payload.summary_message_id) return;
  const chat = await chatDB.getChat(payload.chat_id);
  if (!chat) {
    if (awaitStoredBy) throw new Error("Compression chat unavailable");
    return;
  }
  const chatKey = await chatKeyManager.getKey(payload.chat_id);
  if (!chatKey || !await ensureChatKeySafeForWrite(payload.chat_id, chatKey, "compression checkpoint")) {
    if (awaitStoredBy) throw new Error("Compression chat key unavailable");
    console.warn("[ChatSyncService:AI] Cannot persist compression checkpoint without chat key", payload.chat_id);
    return;
  }
  const encryptedSummary = await encryptWithChatKey(payload.summary_content, chatKey);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const checkpoint: ChatCompressionCheckpoint = {
    id: payload.summary_message_id,
    chat_id: payload.chat_id,
    encrypted_summary: encryptedSummary,
    summary: payload.summary_content,
    compressed_up_to_timestamp: payload.compressed_up_to_timestamp || 0,
    compressed_up_to_message_id: payload.compressed_up_to_message_id,
    covered_message_ids: payload.covered_message_ids,
    compressed_message_count: payload.compressed_message_count || 0,
    summary_token_estimate: payload.summary_token_estimate,
    key_version: chat.key_version ?? null,
    created_at: nowSeconds,
    updated_at: nowSeconds,
  };
  let cancelStored = () => {};
  const stored = awaitStoredBy ? new Promise<void>((resolve, reject) => {
    const onStored = (event: Event) => {
      const data = (event as CustomEvent<{ chat_id: string; checkpoint: ChatCompressionCheckpoint }>).detail;
      if (data?.chat_id !== payload.chat_id || data.checkpoint?.id !== checkpoint.id ||
          data.checkpoint.encrypted_summary !== encryptedSummary ||
          data.checkpoint.compressed_up_to_timestamp !== checkpoint.compressed_up_to_timestamp ||
          data.checkpoint.compressed_up_to_message_id !== checkpoint.compressed_up_to_message_id ||
          data.checkpoint.compressed_message_count !== checkpoint.compressed_message_count) return;
      cancelStored();
      resolve();
    };
    const timeout = setTimeout(() => { cancelStored(); reject(new Error("Compression checkpoint storage timed out")); }, 30_000);
    cancelStored = () => { clearTimeout(timeout); awaitStoredBy.removeEventListener("chatCompressionCheckpointStored", onStored); };
    awaitStoredBy.addEventListener("chatCompressionCheckpointStored", onStored);
  }) : Promise.resolve();
  void stored.catch(() => {});
  try {
    await webSocketService.sendMessage("store_chat_compression_checkpoint", {
    chat_id: payload.chat_id,
    checkpoint_id: checkpoint.id,
    encrypted_summary: encryptedSummary,
    compressed_up_to_timestamp: checkpoint.compressed_up_to_timestamp,
    compressed_up_to_message_id: checkpoint.compressed_up_to_message_id,
    covered_message_ids: checkpoint.covered_message_ids,
    compressed_message_count: checkpoint.compressed_message_count,
    summary_token_estimate: checkpoint.summary_token_estimate,
    key_version: checkpoint.key_version,
    created_at: checkpoint.created_at,
    });
    await stored;
  } finally { cancelStored(); }
}

export async function handleChatCompressionCheckpointStoredImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { chat_id: string; checkpoint: ChatCompressionCheckpoint },
): Promise<void> {
  const checkpoint = payload.checkpoint;
  if (checkpoint.chat_id !== payload.chat_id) throw new Error("Compression checkpoint chat mismatch");
  const chatKey = await chatKeyManager.getKey(payload.chat_id);
  if (chatKey && checkpoint.encrypted_summary && !checkpoint.summary) {
    checkpoint.summary = await decryptWithChatKey(checkpoint.encrypted_summary, chatKey) || undefined;
  }
  // Source IDs are an archival audit manifest; UI history needs only the
  // encrypted summary and cursor, so do not replicate the list into IndexedDB.
  const localCheckpoint = { ...checkpoint };
  delete localCheckpoint.covered_message_ids;
  delete localCheckpoint.summary;
  await chatDB.saveChatCompressionCheckpoint(localCheckpoint);
  if (checkpoint.covered_message_ids?.length) {
    await chatDB.deleteCoveredMessagesForChat(payload.chat_id, checkpoint.covered_message_ids);
  }
  serviceInstance.dispatchEvent(
    new CustomEvent("chatCompressionCheckpointStored", { detail: payload }),
  );
}

export async function handleSpawnSubChatsImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    type: "spawn_sub_chats";
    chat_id: string;
    sub_chats: Array<{
      id: string;
      user_message_id: string;
      prompt: string;
      title?: string;
      category?: string;
      icon?: string;
      wait_for_completion?: boolean;
      focus_id?: string | null;
      project_base?: { project_id: string } | null;
      link?: { kind: "assumption" | "task"; plan_id: string; id: string } | null;
    }>;
  },
): Promise<void> {
  console.info("[ChatSyncService:AI] Received 'spawn_sub_chats' payload:", payload);
  try {
    const parentChatId = payload.chat_id;
    if (!parentChatId) {
      console.error(
        "[ChatSyncService:AI] spawn_sub_chats payload missing chat_id; cannot initialize sub-chats",
        payload,
      );
      return;
    }

    if (!Array.isArray(payload.sub_chats)) {
      console.error(
        "[ChatSyncService:AI] spawn_sub_chats payload missing sub_chats array; cannot initialize sub-chats",
        payload,
      );
      return;
    }

    // Get parent chat key synchronously from ChatKeyManager (should be loaded since parent is active)
    const parentKey = chatKeyManager.getKeySync(parentChatId) || await chatKeyManager.getKey(parentChatId);
    if (!parentKey) {
      console.error(
        `[ChatSyncService:AI] Parent chat key missing for ${parentChatId}, cannot initialize sub-chats`,
      );
      return;
    }

    const { userProfile } = await import("../stores/userProfile");
    const { get } = await import("svelte/store");
    const currentUserId = get(userProfile).user_id;

    for (const sc of payload.sub_chats) {
      const subChatPayload = sc as typeof sc & {
        chat_id?: string;
        message_id?: string;
      };
      const scId = subChatPayload.id || subChatPayload.chat_id;
      const prompt = subChatPayload.prompt || "";
      const userMessageId = subChatPayload.user_message_id || subChatPayload.message_id;
      const waitsForCompletion = subChatPayload.wait_for_completion !== false;

      if (!scId) {
        console.error(
          "[ChatSyncService:AI] Skipping malformed sub-chat payload; missing id",
          { parentChatId, subChatPayload },
        );
        continue;
      }

      // 1. Inject the parent chat's key for the sub-chat.
      // Under zero-knowledge rules, sub-chats share the parent's encryption key.
      chatKeyManager.injectKey(scId, parentKey, "master_key");
      console.info(
        `[ChatSyncService:AI] Injected parent key into sub-chat ${scId}`,
      );

      // 2. Retrieve or create sub-chat record locally in IndexedDB
      let childChat = await chatDB.getChat(scId);
      let childProjectId: string | null = null;
      if (!childChat) {
        const { rustSubchatShell } = await import("./rustCore/chatState/rustSubchat");
        const shell = await rustSubchatShell({
          parentChatId,
          parentKey,
          userId: currentUserId || undefined,
          now: Math.floor(Date.now() / 1000),
          child: subChatPayload,
        });
        const createdChildChat: Chat = shell.chat as unknown as Chat;
        childProjectId = shell.project_id;

        // Encrypt the chat key with the master key for device sync and storage
        const encryptedChatKey = await encryptChatKeyWithMasterKey(parentKey);
        if (encryptedChatKey) {
          createdChildChat.encrypted_chat_key = encryptedChatKey;
        }

        await chatDB.addChat(createdChildChat);
        childChat = createdChildChat;
        console.info(
          `[ChatSyncService:AI] Created child chat record locally for ${scId}`,
        );
        if (childProjectId) {
          try {
            const { placeChatsInProject } = await import("./chatProjectService");
            await placeChatsInProject([createdChildChat], { projectId: childProjectId, folderId: null }, "add");
          } catch (error) {
            console.warn(`[ChatSyncService:AI] Could not add sub-chat ${scId} to its Project`, error);
          }
        }
      }
      void import("./rustCore/chatState/rustSubchat").then(({ linkSubChatAssumption }) =>
        linkSubChatAssumption(scId, subChatPayload.link),
      );
      await flushPendingTypingStartedForChat(serviceInstance, scId);
      serviceInstance.setSubChatProcessing?.(scId, waitsForCompletion);

      // 3. Create the first user message in the sub-chat
      if (!userMessageId) {
        console.warn(
          `[ChatSyncService:AI] Sub-chat ${scId} payload missing user_message_id; created local chat shell only`,
        );
        continue;
      }

      let userMsg = await chatDB.getMessage(userMessageId);
      if (!userMsg) {
        userMsg = {
          message_id: userMessageId,
          chat_id: scId,
          role: "user",
          content: prompt,
          status: "synced",
          created_at: Math.floor(Date.now() / 1000),
          encrypted_content: "", // Will be set by saveMessage encryption hook
        };
        await chatDB.saveMessage(userMsg);
        console.info(
          `[ChatSyncService:AI] Created first user message locally for sub-chat ${scId}`,
        );

        // 4. Sync the sub-chat and user message to Directus via standard sendEncryptedStoragePackage
        const { sendEncryptedStoragePackage } = await import(
          "./sendersChatMessages"
        );
        await sendEncryptedStoragePackage(serviceInstance, {
          chat_id: scId,
          user_message: userMsg,
          include_encrypted_chat_key: true,
        });
        console.info(
          `[ChatSyncService:AI] Synced child chat and user message to Directus for ${scId}`,
        );
      }
    }

    // Dispatch localChatListChanged to update sidebar and carousel
    window.dispatchEvent(
      new CustomEvent("localChatListChanged", {
        detail: { chat_id: parentChatId },
      }),
    );
  } catch (error) {
    console.error(
      `[ChatSyncService:AI] Error handling spawn_sub_chats payload:`,
      error,
    );
  }
}

export function handleSubChatConfirmationRequiredImpl(
  payload: {
    type: "sub_chat_confirmation_required";
    chat_id: string;
    task_id: string;
    message_id: string;
    sub_chats: Array<{
      id: string;
      user_message_id: string;
      prompt: string;
      wait_for_completion?: boolean;
    }>;
    max_auto_sub_chats?: number;
    max_direct_sub_chats?: number;
    existing_sub_chats?: number;
    remaining_sub_chats?: number;
  },
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("subChatConfirmationRequired", { detail: payload }),
  );
}

export function handleSubChatConfirmationResolvedImpl(
  payload: {
    chat_id: string;
    task_id: string;
    status: "approved" | "cancelled" | "expired" | "limit_exceeded";
    message?: string;
    approved_count?: number;
  },
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent("subChatConfirmationResolved", { detail: payload }),
  );
}

export function handleSubChatProgressImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    type: "sub_chat_progress";
    chat_id: string;
    task_id?: string;
    message_id?: string;
    execution_mode?: "parallel" | "sequential";
    status?: "running" | "stopping" | "stopped" | "completed";
    total?: number;
    completed?: number;
    active_sub_chat_id?: string | null;
  },
): void {
  if (typeof window === "undefined") return;
  if (payload.active_sub_chat_id) {
    serviceInstance.setSubChatProcessing?.(
      payload.active_sub_chat_id,
      payload.status !== "completed" && payload.status !== "stopped",
    );
  }
  window.dispatchEvent(
    new CustomEvent("subChatProgress", { detail: payload }),
  );
}

export function handleAwaitingSubChatsCompletionImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    type: "awaiting_sub_chats_completion";
    chat_id: string;
    task_id?: string;
    message_id?: string;
  },
): void {
  const taskInfo = serviceInstance.activeAITasks.get(payload.chat_id);
  const taskMatchesSubChatCompletion = !!payload.task_id && taskInfo?.taskId === payload.task_id;
  if (taskMatchesSubChatCompletion) {
    serviceInstance.activeAITasks.delete(payload.chat_id);
  }
  if (taskInfo && !taskMatchesSubChatCompletion) return;

  if (taskMatchesSubChatCompletion) aiTypingStore.clearTypingForChat(payload.chat_id);
  serviceInstance.dispatchEvent(
    new CustomEvent("aiTaskEnded", {
      detail: {
        chatId: payload.chat_id,
        taskId: payload.task_id,
        userMessageId: taskMatchesSubChatCompletion ? taskInfo.userMessageId : undefined,
        status: "waiting_for_sub_chats",
      },
    }),
  );
}

export async function handleSubChatCompletedImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    type: "sub_chat_completed";
    chat_id: string;
    parent_id?: string;
    message_id?: string;
    task_id?: string;
    summary?: string;
  },
): Promise<void> {
  if (typeof window === "undefined") return;

  const subChatId = payload.chat_id;
  if (!subChatId) {
    console.error("[ChatSyncService:AI] sub_chat_completed payload missing chat_id", payload);
    return;
  }
  serviceInstance.setSubChatProcessing?.(subChatId, false);

  try {
    const chat = await chatDB.getChat(subChatId);
    const now = Math.floor(Date.now() / 1000);
    if (chat) {
      const updatedChat: Chat = {
        ...chat,
        is_sub_chat: true,
        parent_id: chat.parent_id || payload.parent_id || null,
        updated_at: Math.max(chat.updated_at || 0, now),
        last_edited_overall_timestamp: Math.max(chat.last_edited_overall_timestamp || 0, now),
      };

      // payload.summary is the full parent-facing report. Postprocessing and
      // typed recovery own the child's concise navigation summary/title.

      await chatDB.updateChat(updatedChat);
      serviceInstance.dispatchEvent(
        new CustomEvent("chatUpdated", {
          detail: {
            chat_id: subChatId,
            chat: updatedChat,
            type: "sub_chat_completed",
          },
        }),
      );
    }

    window.dispatchEvent(new CustomEvent("subChatCompleted", { detail: payload }));
    window.dispatchEvent(
      new CustomEvent("localChatListChanged", {
        detail: { chat_id: payload.parent_id || subChatId, parent_id: payload.parent_id },
      }),
    );
  } catch (error) {
    console.error("[ChatSyncService:AI] Error handling sub_chat_completed payload:", error);
  }
}

export async function handleAwaitingUserInputImpl(
  serviceInstance: ChatSynchronizationService,
  payload: {
    type: "awaiting_user_input";
    chat_id: string;
    parent_id?: string;
    message_id: string;
    task_id?: string;
    user_message_id?: string;
    question: string;
  },
): Promise<void> {
  console.info("[ChatSyncService:AI] Received 'awaiting_user_input' payload:", payload);
  try {
    if (!payload.chat_id || !payload.message_id || !payload.question) {
      console.error(
        "[ChatSyncService:AI] awaiting_user_input payload missing chat_id, message_id, or question",
        payload,
      );
      return;
    }

    let chat = await chatDB.getChat(payload.chat_id);
    if (!chat) {
      console.error(
        `[ChatSyncService:AI] Sub-chat ${payload.chat_id} not found for awaiting_user_input`,
      );
      return;
    }

    const existingMessage = await chatDB.getMessage(payload.message_id);
    const now = Math.floor(Date.now() / 1000);
    let questionMessage = existingMessage;
    let createdQuestionMessage = false;
    if (!questionMessage) {
      questionMessage = {
        message_id: payload.message_id,
        chat_id: payload.chat_id,
        user_message_id: payload.user_message_id,
        role: "assistant",
        content: payload.question,
        status: "waiting_for_user",
        created_at: now,
        encrypted_content: "",
      };
      await chatDB.saveMessage(questionMessage);
      createdQuestionMessage = true;
      console.info(
        `[ChatSyncService:AI] Saved awaiting_user_input question as assistant message ${payload.message_id}`,
      );
    }

    chat = {
      ...chat,
      updated_at: now,
      last_edited_overall_timestamp: now,
    };
    await chatDB.updateChat(chat);

    const taskId = payload.task_id || payload.message_id;
    aiTypingStore.clearTyping(payload.chat_id, payload.message_id);
    serviceInstance.setSubChatProcessing?.(payload.chat_id, false);
    const taskInfo = serviceInstance.activeAITasks.get(payload.chat_id);
    const taskMatchesAwaitingUserInput = taskInfo?.taskId === taskId;
    if (taskMatchesAwaitingUserInput) {
      serviceInstance.activeAITasks.delete(payload.chat_id);
    }

    serviceInstance.dispatchEvent(
      new CustomEvent("chatUpdated", {
        detail: {
          chat_id: payload.chat_id,
          chat,
          newMessage: questionMessage,
          type: "awaiting_user_input",
        },
      }),
    );
    window.dispatchEvent(
      new CustomEvent("localChatListChanged", {
        detail: { chat_id: payload.parent_id || payload.chat_id },
      }),
    );
    serviceInstance.dispatchEvent(
      new CustomEvent("aiTaskEnded", {
        detail: {
          chatId: payload.chat_id,
          taskId: payload.task_id,
          userMessageId: payload.user_message_id,
          status: "waiting_for_user",
        },
      }),
    );

    if (announceChatMessageOnce(payload.chat_id, questionMessage.message_id, isChatVisiblyActive(payload.chat_id))) {
      unreadMessagesStore.incrementUnread(payload.chat_id, questionMessage.message_id);
      noteChatMessageCard("ai-question", payload.chat_id);
      notificationStore.chatMessage(
        payload.chat_id,
        chat.title || "Sub-chat needs input",
        payload.question,
        undefined,
        chat.category || undefined,
      );
    }

    if (createdQuestionMessage) {
      try {
        await serviceInstance.sendCompletedAIResponse(questionMessage);
      } catch (error) {
        console.error(
          "[ChatSyncService:AI] Error syncing awaiting_user_input question to server:",
          error,
        );
      }
    }
  } catch (error) {
    console.error(
      "[ChatSyncService:AI] Error handling awaiting_user_input payload:",
      error,
    );
  }
}
