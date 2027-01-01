/**
 * Questions the server did not take after they had left the device. It says so in an error that names
 * the message, and starts no answer; without this the question would stand there as if one were coming.
 * Until the server confirms the question, the app counts it as on its way and sends it only once per
 * connection. So sending again is what the app itself does with a message that stays unanswered: it is
 * marked as waiting and the connection is made anew, and the app sends it with the same message id, by
 * which the server knows it as the same question. The check before a question may also be refused; that
 * error names no message, but the app then lays the question aside as waiting, and that names it. What was not taken stays noted on this device
 * (data/unsent.svelte.ts), so the card and the chat still say so on the next visit.
 */
import { chatDB, chatSyncService, webSocketService } from '@repo/ui';
import { chatOfUnsent, forgetUnsent, isUnsent, noteUnsent, sendingAgain } from '../data/unsent.svelte';
import { showToast } from '../input/inputState.svelte';
import { here, keepQuiet, type Quiet } from '../input/quietNotices';
import { S } from './strings';
import { thread } from './thread.svelte';

/** Beginnings of the server's own sentences (message_received_handler.py); it sends no code with them. */
const REFUSED = ['Failed to process message', 'Failed to encrypt message'];

/** The refused check (chat_turn_preflight_handler.py). */
const CHECK_REFUSED = ['Encrypted chat preflight was rejected.', 'Encrypted chat preflight is temporarily unavailable.'];
/** What the app says about a refused question; nobody understands it, and the question says it itself. It stays in the log. */
const TECHNICAL = [
	...CHECK_REFUSED,
	'Failed to process message due to cache error.',
	'Failed to process message - encryption key not found.',
	'Failed to process message - profile error.',
	'Failed to process message - user profile not found.',
	'Failed to encrypt message for cache.'
].map((message) => `Server error: ${message}`);
/** The app lays a question aside right after its check was refused. */
const LAID_ASIDE_MS = 5_000;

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

let technical: Quiet | null = null;
/** While the timeline is open, the technical sentences are taken away before they are drawn. Returns how to stop. */
export function hideTechnical(): () => void {
	const mine = keepQuiet(TECHNICAL, null);
	technical = mine;
	return () => {
		mine.end();
		if (technical === mine) technical = null;
	};
}

/** Notes it and tells the person once: the app sends it again by itself after every new connection. */
function refusedNow(messageId: string, chatId: string): void {
	const known = isUnsent(messageId);
	decided(messageId);
	noteUnsent(messageId, chatId);
	// In its opened chat the question says it itself.
	if (here() === place && !known && thread.chatId !== chatId) showToast(S.refusedElsewhere, true);
}

/** Refused checks the app wanted to tell about; a call that tries again by itself keeps its own quiet. */
const checksTold = (): number => technical?.taken().filter((words) => CHECK_REFUSED.some((c) => words.endsWith(c))).length ?? 0;
let checksSeen = 0;
let checkRefusedAt = 0;

webSocketService.on('error', (payload: unknown) => {
	const { message, chat_id: chatId, message_id: messageId } = (payload ?? {}) as Record<string, unknown>;
	const told = checksTold();
	if (told > checksSeen && CHECK_REFUSED.some((words) => words === message)) checkRefusedAt = Date.now();
	checksSeen = told;
	if (typeof message !== 'string' || typeof chatId !== 'string' || typeof messageId !== 'string') return;
	if (!REFUSED.some((words) => message.startsWith(words))) return;
	// A sentence of the server that is not in the list above is at least taken away again.
	if (here() === place) keepQuiet([`Server error: ${message}`]).end();
	refusedNow(messageId, chatId);
});

chatSyncService.addEventListener('messageStatusChanged', (e: Event) => {
	const { chatId, messageId, status } = (e as CustomEvent<{ chatId?: string; messageId?: string; status?: string }>).detail ?? {};
	// 'failed': the app sent it once more by itself and it was refused again; only the person sends it now.
	if ((status !== 'waiting_for_internet' && status !== 'failed') || !chatId || !messageId || Date.now() - checkRefusedAt > LAID_ASIDE_MS) return;
	checkRefusedAt = 0;
	refusedNow(messageId, chatId);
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
