/** The words of a picture that is too small for a page (the strip above the input, the summary's small tiles). */
import type { DrawnPicture, TimelineCard } from '../core/types';
import { pictureOf } from '../data/cardPictures.svelte';
import { questionPicture } from '../pictures/answer/answerPicture';

/**
 * There is room for one thing. The heading of a table or a step inside the answer would not tell which
 * card it is, so the card's title stands there. Undefined when the card's own picture says enough: a
 * real picture, a figure or a command.
 */
export function titlePicture(card: TimelineCard): DrawnPicture | undefined {
	const picture = pictureOf(card);
	const words = picture?.url ? undefined : picture?.drawn;
	if (!words || words.figure || words.code) return undefined;
	return questionPicture(card.title, words.tint);
}
