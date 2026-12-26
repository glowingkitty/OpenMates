/**
 * Messages the server named as deleted, remembered on this device. The row leaves
 * the server's database a few seconds after everybody was told, so a chat read in
 * between still holds it; it must not be stored on the device again. Only an
 * explicit deletion gets in here, the server's (messageDeletionApply.ts) or the one
 * the person just made (pendingChatDeletions.ts), never a message that was merely
 * missing somewhere. A message id is used once, so an entry
 * can never hide a new message. Kept in localStorage: it has to survive a reload and
 * needs no database version. shell-only: bugfix-in-frozen-code message deletion.
 * Spec: architecture.sync (sync.deletion.offline-device-catches-up).
 */
export const DELETED_MESSAGES_KEY = "openmates_deleted_messages";
/** Newest last. The list of the server finds anything older again. */
const MAX_ENTRIES = 500;

function read(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(DELETED_MESSAGES_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function rememberDeletedMessage(messageId: string): void {
  try {
    const others = read().filter((id) => id !== messageId);
    localStorage.setItem(DELETED_MESSAGES_KEY, JSON.stringify([...others, messageId].slice(-MAX_ENTRIES)));
  } catch (error) {
    // The row itself still goes; only a read that is under way could bring it back.
    console.warn("[MessageDeletion] A deletion could not be remembered:", error);
  }
}

/** The server refused it: the message is still there and is shown again. */
export function forgetDeletedMessage(messageId: string): void {
  localStorage.setItem(DELETED_MESSAGES_KEY, JSON.stringify(read().filter((id) => id !== messageId)));
}

/**
 * Chats deleted while this page is open. A sync answer sent just before the deletion can
 * arrive, or still be on its way into the database, after the server confirmed it. Later
 * answers leave the chat out, so this lives in memory only.
 */
const deletedChats = new Set<string>();

export function rememberDeletedChat(chatId: string): void {
  deletedChats.add(chatId);
}

/** The server refused it: the chat is still there and may be stored again. */
export function forgetDeletedChat(chatId: string): void {
  deletedChats.delete(chatId);
}

/** Ask right before the write: everything awaited earlier may have been overtaken. */
export function isDeletedChat(chatId: string): boolean {
  return deletedChats.has(chatId);
}

export function withoutDeletedMessages<T extends { message_id: string; chat_id?: string }>(messages: T[]): T[] {
  const deleted = new Set(read());
  if (deleted.size === 0 && deletedChats.size === 0) return messages;
  return messages.filter((message) => !deleted.has(message.message_id)
    && !(message.chat_id && deletedChats.has(message.chat_id)));
}
