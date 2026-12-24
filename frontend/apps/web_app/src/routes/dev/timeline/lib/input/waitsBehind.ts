/**
 * A message in a chat goes out after the one before it was accepted. When that one stays without
 * an answer from the server (the page was left right after sending it), the existing send path
 * waits for it without end, and so would the field. Here that waiting is ended: the send path then
 * refuses the message itself and takes back its local copy, so the words can stay in the field and
 * be sent again. A message that no longer waits is not touched by this: nothing can go out twice.
 */
import { chatDB } from '@openmates/ui/src/services/db';
import { failPersonalChatMessage } from '@openmates/ui/src/services/personalChatTurnBarrier';

/** A message that came through its check late still gets this long. */
const LEAST_MS = 5_000;

async function endWaiting(chatId: string, messageId: string): Promise<void> {
	const earlier = (await chatDB.getMessagesForChat(chatId)).filter((m) => m.role === 'user' && m.message_id !== messageId);
	for (const { message_id } of earlier) {
		failPersonalChatMessage(chatId, message_id, new Error('The message before this one was not confirmed in time'));
	}
}

/** Ends the waiting of this message at that time; the returned function calls it off. */
export function waitAtMost(until: number, chatId: string, messageId: string): () => void {
	const timer = setTimeout(
		() => {
			console.warn('[timeline/input] the message waited too long behind an earlier one');
			endWaiting(chatId, messageId).catch((error: unknown) =>
				console.error('[timeline/input] the messages before this one could not be read', error)
			);
		},
		Math.max(LEAST_MS, until - Date.now())
	);
	return () => clearTimeout(timer);
}
