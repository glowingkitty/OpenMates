/**
 * Keeps finished answers. A message sent here marks its chat as open, so the server streams
 * the answer; an answer without a sealed recovery job is then stored only by whoever shows it
 * (in the current app the chat screen, which is not mounted on this page). This hands the last
 * chunk to the existing store path for chats that are not open: it encrypts the answer with
 * the chat key, saves it on this device and on the server, ends the task and announces it, and
 * it leaves sealed and interim answers to the recovery path. Runs for every chat, whether or
 * not its card is open.
 */
import { chatDB, chatSyncService } from '@repo/ui';
import { handleAIBackgroundResponseCompletedImpl } from '@openmates/ui/src/services/chatSyncServiceHandlersAI';
import { announceChatMessageOnce } from '@openmates/ui/src/services/chatMessageNotificationReceipt';
import type { AIMessageUpdatePayload } from '@openmates/ui/src/types/chat';
import { startOwnPreview } from './ownPreview';

async function keep(chunk: AIMessageUpdatePayload, seen: boolean): Promise<void> {
	const { full_content_so_far: content, chat_id, message_id } = chunk;
	// The reader watched it arrive, so it is not announced as new.
	if (seen) announceChatMessageOnce(chat_id, message_id, true);
	await handleAIBackgroundResponseCompletedImpl(chatSyncService, { ...chunk, full_content: content });
	// An answer continued after a skill reuses the id of its first part, and saving keeps the
	// first part; the last chunk is the complete text.
	const stored = await chatDB.getMessage(message_id);
	if (stored?.role !== 'assistant' || stored.status !== 'synced' || stored.content === content) return;
	const complete = { ...stored, content };
	const replaced = await chatDB.replaceMessageById(complete, {
		allowedExistingStatuses: ['streaming', 'synced'],
		expectedExistingRole: 'assistant'
	});
	if (!replaced) throw new Error('The complete answer could not replace its first part');
	await chatSyncService.sendCompletedAIResponse(complete);
	chatSyncService.dispatchEvent(new CustomEvent('chatUpdated', { detail: { chat_id, newMessage: complete } }));
}

/** Starts keeping answers; returns the stop function. `isOpen` tells whether a chat is on screen. */
export function keepAnswers(isOpen: (chatId: string) => boolean): () => void {
	const onChunk = (event: Event): void => {
		const chunk = (event as CustomEvent<AIMessageUpdatePayload>).detail;
		if (!chunk?.is_final_chunk || typeof chunk.full_content_so_far !== 'string') return;
		const seen = isOpen(chunk.chat_id);
		startOwnPreview(chunk.chat_id, chunk.message_id, chunk.full_content_so_far);
		keep(chunk, seen).catch((error: unknown) => {
			console.error('[timeline/chat] storing the answer failed', error);
		});
	};
	chatSyncService.addEventListener('aiMessageChunk', onChunk);
	return () => chatSyncService.removeEventListener('aiMessageChunk', onChunk);
}
