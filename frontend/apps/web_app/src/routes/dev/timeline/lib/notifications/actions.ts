/** What tapping a chat's notice does: open its card, or its chat with the text field ready. */
import { cardById } from '../data/cards.svelte';
import { nav, openCard, openChatOf } from '../core/nav.svelte';
import { screenOf } from '../core/screenOf';

export function openChatNotice(chatId: string): void {
	const card = cardById(chatId);
	// A chat the timeline has not loaded has no card to open yet; its messages are there.
	if (card) openCard(chatId, screenOf(card));
	else openChatOf(chatId);
}

/** Called straight from the tap: an iPhone shows its keyboard only then. */
export function replyToChat(chatId: string): void {
	openChatOf(chatId);
	nav.typing = true;
}
