/**
 * The calm colour and page position of a drawn picture. The hue comes from the tint seed, so
 * chats of one project stay in one family of colours; which of its three hues, the shade and the
 * position come from the chat, so two neighbours of the same project still look different and a
 * card keeps its colour while its title, question and answer take turns.
 */
import type { DrawnPicture } from '../core/types';

/** Calm hues around the circle, far enough apart to be told from each other when this soft:
 * sand, clay, rose, violet, indigo, blue, teal, green. */
const HUES = [75, 35, 0, 315, 280, 245, 200, 150];

export type PagePlace = 'left' | 'middle' | 'right' | 'wide';
const PLACES: readonly PagePlace[] = ['middle', 'left', 'wide', 'right'];

export interface PictureLook {
	hue: number;
	/** 0, 1 or 2: how strong the soft colour is. */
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
		// one of three hues side by side: a project keeps its family, its cards differ
		hue: HUES[(hash(picture.tint) + ((content >>> 4) % 3)) % HUES.length],
		shade: content % 3,
		place: PLACES[(content >>> 8) % PLACES.length]
	};
}
