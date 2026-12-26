/** Letters that stay easy to read: a word that is too long for its place gets a hyphen instead of tiny letters. */
import { breakable } from '../fit';
import { fit, linesOf } from './fitText';

/** Height of a line of `.big`, in sizes of its letters (InfoPicture.svelte). */
const BIG_LINE = 1.02;

export interface Fitted {
	/** The text as it is to be drawn; hyphens may stand inside a long word. */
	text: string;
	size: number;
}

/** The text with hyphens inside its long words, and the same as wide as it can get at the end of a line. */
function split(text: string): { text: string; seen: string } {
	const soft = breakable(text, 12);
	return { text: soft, seen: soft.replaceAll('­', '-') };
}

/** Like `fit`, but a long word takes a hyphen before the letters get smaller than `least`. */
export function readable(text: string, most: number, width: number, least: number, lines = Infinity): Fitted {
	const size = fit(text, most, width, lines, least);
	if (size >= least) return { text, size };
	const parts = split(text);
	return { text: parts.text, size: fit(parts.seen, most, width, lines, least) };
}

/** A number with its unit and nothing else: "8,848.86 m", "40 minutes". */
const MEASURE = /^[^\p{L}\d]{0,2}\d[\d.,\s]*[\p{L}°%€$£/²³]{1,12}$/u;

/**
 * The largest letters, up to `most`, with which a text fits both the width and the height of its
 * place. Below `easy` a long word goes on two lines.
 */
export function fitBox(text: string, most: number, width: number, height: number, easy: number): Fitted {
	if (MEASURE.test(text.trim())) {
		// The unit never stands alone on a second line; the letters get smaller instead.
		const size = Math.min(fit(text.trim(), most, width, 1, 1), Math.floor((height / BIG_LINE) * 2) / 2);
		if (size >= easy / 2) return { text: text.trim().replace(/\s+/g, '\u00a0'), size };
	}
	let seen = text;
	let drawn = text;
	let size = fit(text, most, width, Infinity, 1);
	if (size < easy) {
		({ text: drawn, seen } = split(text));
		size = Math.min(...seen.split(/\s+/).map((word) => fit(word, most, width, 2, easy)));
	}
	while (size > 12 && linesOf(seen, size, width) * size * BIG_LINE > height) size -= 0.5;
	return { text: drawn, size };
}
