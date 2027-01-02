/**
 * The calm colour and page position of a drawn picture. The hue comes from the tint seed (the
 * project, else the category, else the chat), so what belongs together looks related. Shade and
 * position come from the chat, so its neighbours still differ. What is drawn decides nothing.
 */
import type { DrawnPicture } from '../core/types';

/** Calm hues around the circle, far enough apart to be told from each other when this soft:
 * sand, clay, rose, violet, indigo, blue, teal, green. */
const HUES = [75, 35, 0, 315, 280, 245, 200, 150];

export type PagePlace = 'left' | 'middle' | 'right' | 'wide';
const PLACES: readonly PagePlace[] = ['middle', 'left', 'wide', 'right'];

export interface PictureLook {
	hue: number;
	/** 0 to 3: how strong the soft colour is. */
	shade: number;
	place: PagePlace;
}

/** FNV-1a with a final mix, so that ids differing in one character spread out. */
function hash(text: string): number {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
	h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
	return (h ^ (h >>> 13)) >>> 0;
}

/** `chat`: id of the chat; without one the picture's own words decide. */
export function lookOf(picture: DrawnPicture, chat?: string): PictureLook {
	const content = hash(
		chat ?? [picture.layout, picture.heading, picture.figure, picture.code, picture.rows?.[0]?.cells.join(' ')].join('|')
	);
	return {
		hue: HUES[hash(picture.tint) % HUES.length],
		shade: content % 4,
		place: PLACES[(content >>> 8) % PLACES.length]
	};
}
