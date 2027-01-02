/**
 * A chat in which nothing was said yet, for example a call that ended without a word. It gets no
 * card in the timeline until its first message is there. The app's own notes that a call began and
 * ended are messages of the chat too, but nobody said them.
 */
import type { Chat } from '@openmates/ui/src/types/chat';

/** "Call started" and "call ended": a chat that counts more messages is not read here. */
const CALL_NOTES = 2;

type Counted = Pick<Chat, 'chat_id' | 'messages_v' | 'encrypted_title' | 'encrypted_draft_md'>;

/**
 * True only when reading the messages worked and found every one the chat counts, and none of them
 * is from a person or the assistant. A message that is stored here but not confirmed yet counts; a
 * failed read never means "none".
 */
export async function isSilent(chat: Counted, read: (chatId: string) => Promise<{ role?: string }[]>): Promise<boolean> {
	if (typeof chat.messages_v !== 'number' || chat.messages_v > CALL_NOTES || chat.encrypted_title || chat.encrypted_draft_md) return false;
	try {
		const messages = await read(chat.chat_id);
		return messages.length >= chat.messages_v && messages.every((message) => message.role === 'system');
	} catch (error) {
		console.warn('[timeline] the messages of a chat without a name could not be read:', error);
		return false;
	}
}
