/**
 * Which screen a tap on a card opens, decided at the tap from what the card already knows and never
 * after loading, so only one screen glides in. The timeline, the months, the pages of projects,
 * tasks and workflows and the step to a neighbouring card all ask here.
 */
import type { TimelineCard } from './types';

/**
 * `result`: the card asks something (the opened card then shows the question), has no chat behind
 * it, or its newest answer is itself a thing to open: a website, a picture, a document, an app.
 * `chat`: everything else, also a card that is still being worked on or whose details are missing.
 * A picture on the card says nothing about this: an answer in words has one as well.
 */
export function screenOf(card: TimelineCard | undefined): 'result' | 'chat' {
	if (!card) return 'chat';
	if (card.question || !card.chatId) return 'result';
	if (card.state === 'running') return 'chat';
	return card.result ? 'result' : 'chat';
}
