/**
 * sendToCard (CONTRACT.md): what the user types, dictates or picks while a card is open goes
 * into that card's chat as a normal user message, through the current app's own send path
 * (input/composerSend.ts). The card id is the chat id for chat cards. The message shows in
 * the open chat at once and goes away again if the send is refused.
 * An idea of "For you" has no chat yet: it is saved as one first, and the words go in there.
 */
import { addLocalMessage, dropLocalMessage } from '../chat/thread.svelte';
import { go, nav } from '../core/nav.svelte';
import type { TimelineCard } from '../core/types';
import { sendParts, type Part } from '../input/composerSend';
import { loadCards, loadForYou } from './peers';
import { S } from './strings';

/** Only asks so far: nothing is stored and there is no chat to send to. */
export const isIdea = (card: TimelineCard): boolean => card.source === 'suggestion' && !card.chatId;

/**
 * Saves the idea as a real chat and opens that in its place, so Back still leads to the timeline.
 * Rejects with the reason to show; the idea then stays open. The idea leaves the list once it is
 * saved, so everything needed of the card is read before.
 */
export async function openIdea(card: TimelineCard, mode: 'result' | 'chat'): Promise<string> {
	const { id, sourceId } = card;
	const ideas = await loadForYou();
	const chatId = ideas && sourceId ? await ideas.openForYou(sourceId) : null;
	if (!chatId) throw new Error(ideas?.forYou.error ?? S.ideaFailed);
	if (nav.open?.kind === 'card' && nav.open.id === id) {
		go({ open: { kind: 'card', id: chatId, mode } }, { remember: false });
	}
	return chatId;
}

/** Chat behind a card: the card's chatId when the timeline knows it, else the id itself. */
export async function chatIdOf(cardId: string): Promise<string> {
	const card = (await loadCards())?.cardById(cardId);
	if (card && isIdea(card)) return openIdea(card, 'chat');
	return card?.chatId ?? cardId;
}

/** Text and files in the order they were written. */
export async function sendPartsToCard(cardId: string, parts: Part[], sameSender?: () => boolean): Promise<void> {
	await sendParts(await chatIdOf(cardId), parts, {
		onLocalMessage: addLocalMessage,
		onRejected: dropLocalMessage,
		sameSender
	});
}

export async function sendToCard(cardId: string, text: string, attachments: File[] = []): Promise<void> {
	await sendPartsToCard(cardId, text ? [text, ...attachments] : attachments);
}
