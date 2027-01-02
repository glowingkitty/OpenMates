/**
 * Takes one deleted message off this device: the row, its embeds and highlights,
 * the search index and every open view. Shared by the live `message_deleted`
 * broadcast and the catch-up of a device that was offline
 * (rustCore/sync/rustMessageDeletions.ts). Spec: architecture.sync
 * (sync.deletion.offline-device-catches-up).
 */
import type { ChatSynchronizationService } from "./chatSyncService";
import { chatDB } from "./db";
import { rememberDeletedMessage } from "./deletedMessages";
import { removePendingMessageDeletion } from "./pendingChatDeletions";

export async function applyMessageDeletion(
  service: ChatSynchronizationService,
  chatId: string,
  messageId: string,
  embedIds: readonly string[] = [],
): Promise<void> {
  // First, so that a read under way cannot store the message again.
  rememberDeletedMessage(messageId);
  removePendingMessageDeletion(messageId);
  // Idempotent: a message that is already gone is no error.
  await chatDB.deleteMessage(messageId);
  // The row is gone at this point: a failed follow-up is logged, and the open
  // views still have to hear about the deletion.
  try {
    if (embedIds.length > 0) {
      const { embedStore } = await import("./embedStore");
      for (const embedId of embedIds) await embedStore.deleteEmbed(embedId);
    }
  } catch (error) {
    console.warn("[MessageDeletion] Embeds of a deleted message were not removed:", error);
  }
  try {
    const [{ deleteHighlightsForMessage }, { clearHighlightsForMessage }] =
      await Promise.all([
        import("./db/messageHighlights"),
        import("../stores/messageHighlightsStore"),
      ]);
    await deleteHighlightsForMessage(chatDB, chatId, messageId);
    clearHighlightsForMessage(chatId, messageId);
  } catch (error) {
    console.warn("[MessageDeletion] Highlights of a deleted message were not removed:", error);
  }
  try {
    const [{ invalidateChatSearchIndex }, { chatListCache }] = await Promise.all([
      import("./searchService"),
      import("./chatListCache"),
    ]);
    invalidateChatSearchIndex(chatId);
    chatListCache.invalidateLastMessage(chatId);
  } catch (error) {
    console.warn("[MessageDeletion] Search was not refreshed after a deletion:", error);
  }
  service.dispatchEvent(
    new CustomEvent("messageDeleted", { detail: { chatId, messageId } }),
  );
}
