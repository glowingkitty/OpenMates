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
import type { Message } from '@repo/ui';
import { setMessageStatus } from '@openmates/ui/src/services/incognitoPending';
import { applyMessageDeletion } from '@openmates/ui/src/services/messageDeletionApply';
import { embedIdsOf, wordsOf } from '../card/result';
import { nav, openChatOf } from '../core/nav.svelte';
import { chatOfUnsent, forgetUnsent, isUnsent, noteUnsent, sendingAgain } from '../data/unsent.svelte';
import { showToast } from '../input/inputState.svelte';
import { here, keepQuiet, type Quiet } from '../input/quietNotices';
import { S } from './strings';
import { thread } from './thread.svelte';

const PAUSED = 'Saved-chat sending is temporarily paused. Please retry shortly.';
/** Another device has deleted the chat: a second try can only go into a new one. */
const DELETED = 'This chat was deleted. Please send your message in a new chat.';
/** The same from the check before a question: the chat it asks into is not on the server any more. */
const GONE = 'chat_not_found';
/** Beginnings of the server's own sentences (message_received_handler.py). */
const REFUSED = ['Failed to process message', 'Failed to encrypt message', PAUSED, DELETED];

/** The refused check (chat_turn_preflight_handler.py). */
const CHECK_REFUSED = ['Encrypted chat preflight was rejected.', 'Encrypted chat preflight is temporarily unavailable.'];
/** What the app says about a refused question; nobody understands it, and the question says it itself. It stays in the log. */
const TECHNICAL = [
	...CHECK_REFUSED,
	PAUSED,
	DELETED,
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
/** Questions into a chat that is gone. */
const homeless = new Set<string>();
/** Questions the server has, but whose answer was given up before it began: under their id none ever comes. */
const ended = new Set<string>();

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
export function refusedNow(messageId: string, chatId: string): void {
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

function onError(payload: unknown): void {
	const { code, message, chat_id: chatId, message_id: messageId, turn_ended_without_answer: over } = (payload ?? {}) as Record<string, unknown>;
	const told = checksTold();
	if (told > checksSeen && CHECK_REFUSED.some((words) => words === message)) checkRefusedAt = Date.now();
	checksSeen = told;
	if (typeof message !== 'string' || typeof chatId !== 'string' || typeof messageId !== 'string') return;
	const gone = message === DELETED || (code === GONE && message === CHECK_REFUSED[0]);
	const unanswered = over === true && message === CHECK_REFUSED[0];
	if (!gone && !unanswered && !REFUSED.some((words) => message.startsWith(words))) return;
	// A sentence of the server that is not in the list above is at least taken away again.
	if (here() === place) keepQuiet([`Server error: ${message}`]).end();
	if (gone) homeless.add(messageId);
	if (unanswered) ended.add(messageId);
	refusedNow(messageId, chatId);
}

const listen = (): void => webSocketService.on('error', onError);
listen();
// Signing out takes every listener off the shared connection.
webSocketService.addEventListener('handlers_cleared', listen);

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
	homeless.delete(messageId);
	ended.delete(messageId);
	forgetUnsent(messageId);
});

/** The question of a chat that is gone starts a new chat, which opens. The old one leaves this device with the next sync. */
async function askAnew(messageId: string): Promise<void> {
	const content = (await chatDB.getMessage(messageId))?.content;
	if (typeof content !== 'string') throw new Error('the question is not on this device');
	// A photo belongs to the chat that was deleted.
	if (embedIdsOf({ content }).length > 0) return showToast(S.chatDeleted, true);
	const { startNewChat } = await import('../input/send');
	const from = nav.open;
	await startNewChat([wordsOf(content)]);
	homeless.delete(messageId);
	forgetUnsent(messageId);
	if (nav.freshCardId && nav.open === from) openChatOf(nav.freshCardId);
}

/**
 * The same words as a new question of the same chat. They are stored under the new id before the old
 * question leaves, so they are on the device all the time and the question stands there once.
 */
async function askUnderNewId(messageId: string, chatId: string): Promise<void> {
	const [old, chat, rows] = await Promise.all([chatDB.getMessage(messageId), chatDB.getChat(chatId), chatDB.getMessagesForChat(chatId)]);
	if (!chat) throw new Error('the chat is not on this device');
	if (typeof old?.content !== 'string') throw new Error('the question is not on this device');
	// Its files would be deleted with it. Such a question is sent another way and does not end like this.
	if (embedIdsOf({ content: old.content }).length > 0) throw new Error('a question with files is not asked anew');
	// Without an earlier message the chat begins anew, as after changing its first question. Earlier ones
	// that only the server holds are not passed over: then the question is refused and says so.
	const first = chat.message_window_has_more_before !== true && rows.every((m) => m.message_id === messageId || m.role === 'system');
	const again: Message = {
		message_id: `${chatId.slice(-10)}-${crypto.randomUUID()}`,
		chat_id: chatId,
		role: 'user',
		content: old.content,
		status: 'sending',
		created_at: Math.floor(Date.now() / 1000),
		sender_name: old.sender_name,
		pii_mappings: old.pii_mappings,
		preserve_draft: true,
		...(first ? { starts_chat_over: true } : {})
	};
	await chatDB.saveMessage(again);
	// Counted like every further question: the server has this chat already, also if it was its first one.
	await chatDB.updateChat({ ...chat, messages_v: (chat.messages_v || 0) + 1 });
	await applyMessageDeletion(chatSyncService, chatId, messageId);
	ended.delete(messageId);
	forgetUnsent(messageId);
	chatSyncService.dispatchEvent(new CustomEvent('chatUpdated', { detail: { chat_id: chatId, type: 'message_added', newMessage: again } }));
	// Without a connection the app keeps the deletion noted and repeats it.
	await chatSyncService
		.sendDeleteMessage(chatId, messageId)
		.catch((error: unknown) => console.warn('[timeline/chat] the old question leaves the server later', error));
	// From here on it is an ordinary question: what becomes of it is said under its own id.
	try {
		await chatSyncService.sendNewMessage(again);
	} catch (error) {
		console.error('[timeline/chat] the question asked anew did not leave', error);
		await chatDB.updateMessageStatus(again.message_id, 'waiting_for_internet');
		noteUnsent(again.message_id, chatId);
	}
}

/** Sends the stored question once more. If no answer starts, the question says so again. */
export async function sendAgain(messageId: string): Promise<void> {
	const chatId = chatOfUnsent(messageId);
	if (!chatId || !isUnsent(messageId)) return;
	if (homeless.has(messageId)) {
		sendingAgain(messageId);
		try {
			await askAnew(messageId);
		} catch (error) {
			console.error('[timeline/chat] asking in a new chat failed', error);
		}
		// Whatever did not go out goes on saying so.
		if (homeless.has(messageId)) noteUnsent(messageId, chatId);
		return;
	}
	if (ended.has(messageId)) {
		sendingAgain(messageId);
		try {
			await askUnderNewId(messageId, chatId);
		} catch (error) {
			console.error('[timeline/chat] asking the question anew failed', error);
			if (ended.has(messageId)) noteUnsent(messageId, chatId);
		}
		return;
	}
	sendingAgain(messageId);
	const sayAgain = (): void => {
		decided(messageId);
		noteUnsent(messageId, chatId);
	};
	trying.set(messageId, setTimeout(sayAgain, NO_ANSWER_MS));
	try {
		await setMessageStatus({ chat_id: chatId, message_id: messageId }, 'waiting_for_internet');
		webSocketService.forceReconnect('the server did not take a question');
	} catch (error) {
		console.error('[timeline/chat] sending the question again failed', error);
		sayAgain();
	}
}
