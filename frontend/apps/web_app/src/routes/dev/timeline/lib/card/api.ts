/**
 * sendToCard (CONTRACT.md): what the user types, dictates or picks while a card is open goes
 * into that card's chat as a normal user message, through the current app's own send path
 * (input/composerSend.ts). The card id is the chat id for chat cards. The message shows in
 * the open chat at once and goes away again if the send is refused.
 */
import { addLocalMessage, dropLocalMessage } from '../chat/thread.svelte';
import { sendParts, type Part } from '../input/composerSend';
import { loadCards } from './peers';

/** Chat behind a card: the card's chatId when the timeline knows it, else the id itself. */
export async function chatIdOf(cardId: string): Promise<string> {
	const cards = await loadCards();
	return cards?.cardById(cardId)?.chatId ?? cardId;
}

/** Text and files in the order they were written. */
export async function sendPartsToCard(cardId: string, parts: Part[]): Promise<void> {
	await sendParts(await chatIdOf(cardId), parts, {
		onLocalMessage: addLocalMessage,
		onRejected: dropLocalMessage
	});
}

export async function sendToCard(cardId: string, text: string, attachments: File[] = []): Promise<void> {
	await sendPartsToCard(cardId, text ? [text, ...attachments] : attachments);
}
