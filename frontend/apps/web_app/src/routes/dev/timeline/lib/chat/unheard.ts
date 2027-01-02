/**
 * Incognito questions of which the server never said that it has them, because they left on a connection
 * that had already died. A saved question is then sent again by the app itself, and the server knows it by
 * its id. Of an Incognito chat the server keeps nothing: it would answer and charge a second time. So
 * the question says that it was not sent, and only the person sends it again.
 */
import { chatSyncService, webSocketService } from '@repo/ui';
import type { Message } from '@repo/ui';
import { incognitoChatService } from '@openmates/ui/src/services/incognitoChatService';
import { isMessageInPreparation } from '@openmates/ui/src/services/messagesInPreparation';
import { refusedNow } from './refused.svelte';

/** So long the app itself may still bring such a question to the server over the new connection. */
export const SETTLE_MS = 15_000;

type Row = Pick<Message, 'chat_id' | 'message_id'>;

/** Questions the server has taken, as far as this page heard it. */
const heard = new Set<string>();

/** Questions that count as on their way without a sign from the server and without an answer. */
async function unheard(): Promise<Row[]> {
	const found: Row[] = [];
	for (const { chat_id } of await incognitoChatService.getAllChats()) {
		const rows = await incognitoChatService.getMessagesForChat(chat_id);
		rows.forEach(({ message_id, role, status }, at) => {
			if (role !== 'user' || status !== 'sending' || heard.has(message_id) || isMessageInPreparation(message_id)) return;
			if (!rows.slice(at + 1).some((later) => later.role === 'assistant')) found.push({ chat_id, message_id });
		});
	}
	return found;
}

let settling: ReturnType<typeof setTimeout> | undefined;

/** Looks when the new connection stands and again a while later: only what left before it is meant. */
async function afterReconnect(): Promise<void> {
	clearTimeout(settling);
	const before = await unheard();
	if (before.length === 0) return;
	settling = setTimeout(() => {
		void unheard()
			.then((now) => now.filter((one) => before.some((old) => old.message_id === one.message_id)).forEach((one) => refusedNow(one.message_id, one.chat_id)))
			.catch((error: unknown) => console.error('[timeline/chat] Incognito questions without a sign could not be read', error));
	}, SETTLE_MS);
}

function onConfirmed(payload: unknown): void {
	const id = (payload as { message_id?: unknown } | null)?.message_id;
	if (typeof id === 'string') heard.add(id);
}

const listen = (): void => webSocketService.on('chat_message_confirmed', onConfirmed);
listen();
// Signing out takes every listener off the shared connection.
webSocketService.addEventListener('handlers_cleared', listen);
chatSyncService.addEventListener('aiTaskInitiated', (e: Event) => {
	const id = (e as CustomEvent<{ user_message_id?: string }>).detail?.user_message_id;
	if (id) heard.add(id);
});
chatSyncService.addEventListener('webSocketConnected', () => {
	void afterReconnect().catch((error: unknown) => console.error('[timeline/chat] Incognito questions could not be read', error));
});
