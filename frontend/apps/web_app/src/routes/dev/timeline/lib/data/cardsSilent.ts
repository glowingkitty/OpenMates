/**
 * A chat in which nothing was said yet, for example a call that ended without a word. It gets no
 * card in the timeline until its first message is there.
 */
import type { Chat } from '@openmates/ui/src/types/chat';

type Counted = Pick<Chat, 'chat_id' | 'messages_v' | 'encrypted_title' | 'encrypted_draft_md'>;

/**
 * True only when the chat counts no messages and reading them worked and found none. A message that
 * is stored here but not confirmed yet counts; a failed read never means "none".
 */
export async function isSilent(chat: Counted, read: (chatId: string) => Promise<unknown[]>): Promise<boolean> {
	if (chat.messages_v !== 0 || chat.encrypted_title || chat.encrypted_draft_md) return false;
	try {
		return (await read(chat.chat_id)).length === 0;
	} catch (error) {
		console.warn('[timeline] the messages of a chat without a name could not be read:', error);
		return false;
	}
}
