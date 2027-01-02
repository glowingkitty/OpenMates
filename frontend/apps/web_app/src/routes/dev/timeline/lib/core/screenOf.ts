/**
 * Which screen a tap on a card opens, decided at the tap from what the card already knows and never
 * after loading, so only one screen glides in. The timeline, the months, the pages of projects,
 * tasks and workflows and the step to a neighbouring card all ask here.
 */
import type { TimelineCard } from './types';

/** Whether the card shows a picture now, not only a message; the finder of the pictures answers (data/cardPictures.svelte.ts). */
let showsPicture: (card: TimelineCard) => boolean = () => false;
export const askPictures = (shows: typeof showsPicture): void => void (showsPicture = shows);

/**
 * `result`: the card shows a picture, whatever it is made of (a photo, a stitch pattern, a page, code,
 * a table, the picture of a template): the tap fills the screen with it, and the chat is one more tap
 * away (owner's rule, 26 Dec). Also a card that asks something (the opened card then shows the
 * question) and one that has no chat behind it.
 * `chat`: a card that shows only a message, is still being worked on or whose picture is not here yet.
 */
export function screenOf(card: TimelineCard | undefined): 'result' | 'chat' {
	if (!card) return 'chat';
	if (card.question || !card.chatId) return 'result';
	if (card.state === 'running') return 'chat';
	return card.result || showsPicture(card) ? 'result' : 'chat';
}
