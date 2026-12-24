/**
 * Opens a chat with the text field ready, for the reply button of a notification (area H).
 * What is typed then goes to that chat, like everything written while a card is open.
 */
import { nav, openChatOf } from '../core/nav.svelte';
import { input } from './inputState.svelte';

/** Has to be called inside the tap itself: a phone shows its keyboard only then. */
export function replyTo(cardId: string): void {
	const open = nav.open;
	if (!(open?.kind === 'card' && open.id === cardId && open.mode === 'chat')) openChatOf(cardId);
	input.plusOpen = false;
	nav.pen = null;
	nav.typing = true;
}
