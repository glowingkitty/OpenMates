/**
 * Questions the server did not take after they had left the device. It says so in an error that names
 * the message, and starts no answer; without this the question would stand there as if one were coming.
 * Until the server confirms the question, the app counts it as on its way and sends it only once per
 * connection. So sending again is what the app itself does with a message that stays unanswered: it is
 * marked as waiting and the connection is made anew, and the app sends it with the same message id, by
 * which the server knows it as the same question. What was not taken stays noted on this device
 * (data/unsent.svelte.ts), so the card and the chat still say so on the next visit.
 */
import { chatDB, chatSyncService, webSocketService } from '@repo/ui';
import { chatOfUnsent, forgetUnsent, isUnsent, noteUnsent, sendingAgain } from '../data/unsent.svelte';
import { showToast } from '../input/inputState.svelte';
import { here, keepQuiet } from '../input/quietNotices';
import { S } from './strings';
import { thread } from './thread.svelte';

/** Beginnings of the server's own sentences (message_received_handler.py); it sends no code with them. */
const REFUSED = ['Failed to process message', 'Failed to encrypt message'];

/** After this time without an answer or a refusal, a question that was sent again says so once more. */
export const NO_ANSWER_MS = 30_000;

/** The page this belongs to: on any other the app speaks for itself. */
const place = here();

/** Sent again and waiting for what the server says. */
const trying = new Map<string, ReturnType<typeof setTimeout>>();

function decided(messageId: string): void {
	clearTimeout(trying.get(messageId));
	trying.delete(messageId);
}

export const wasRefused = isUnsent;

webSocketService.on('error', (payload: unknown) => {
	const { message, chat_id: chatId, message_id: messageId } = (payload ?? {}) as Record<string, unknown>;
	if (typeof message !== 'string' || typeof chatId !== 'string' || typeof messageId !== 'string') return;
	if (!REFUSED.some((words) => message.startsWith(words))) return;
	// The app sends it again by itself after every new connection; the person has been told then.
	const known = isUnsent(messageId);
	decided(messageId);
	noteUnsent(messageId, chatId);
	if (here() !== place) return;
	// The app's own notice names a cache error of the server and lies over the question.
	keepQuiet([`Server error: ${message}`]).end();
	// In its opened chat the question says it itself.
	if (!known && thread.chatId !== chatId) showToast(S.refusedElsewhere, true);
});

// Taken after all, by a tap or because the app sent it again after a reconnect.
chatSyncService.addEventListener('aiTaskInitiated', (e: Event) => {
	const { user_message_id: messageId } = (e as CustomEvent<{ user_message_id?: string }>).detail ?? {};
	if (!messageId) return;
	decided(messageId);
	forgetUnsent(messageId);
});

/** Sends the stored question once more. If no answer starts, the question says so again. */
export async function sendAgain(messageId: string): Promise<void> {
	const chatId = chatOfUnsent(messageId);
	if (!chatId || !isUnsent(messageId)) return;
	sendingAgain(messageId);
	const sayAgain = (): void => {
		decided(messageId);
		noteUnsent(messageId, chatId);
	};
	trying.set(messageId, setTimeout(sayAgain, NO_ANSWER_MS));
	try {
		await chatDB.updateMessageStatus(messageId, 'waiting_for_internet');
		webSocketService.forceReconnect('the server did not take a question');
	} catch (error) {
		console.error('[timeline/chat] sending the question again failed', error);
		sayAgain();
	}
}
