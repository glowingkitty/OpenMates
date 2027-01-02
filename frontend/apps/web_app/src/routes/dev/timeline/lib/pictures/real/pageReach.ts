/**
 * How far a written page fills the picture area of a card, read from a small drawing of it on
 * white. Pure: the drawing itself is made in realPicture.ts.
 */

/** From here on a colour counts as white, and up to here two colours as the same. */
const WHITE = 250;
const SAME = 6;

export interface Measured {
	/** How far down it shows something, as a part of its height. */
	reach: number;
	/** The same without the page's own ground: a coloured page can be empty below its first lines. */
	content: number;
	/** It shows something right of the page's own width. */
	tooWide: boolean;
	/** The one colour its lowest line has from side to side, when it ends above the edge. */
	colour?: string;
}

/** `dots`: four numbers for every point of the drawing; `page`: how many of its columns are the page. */
export function measure(dots: ArrayLike<number>, width: number, height: number, page: number): Measured {
	const shows = (from: number, to: number, y: number): boolean => {
		for (let i = (y * width + from) * 4; i < (y * width + to) * 4; i += 4) {
			if (dots[i] < WHITE || dots[i + 1] < WHITE || dots[i + 2] < WHITE) return true;
		}
		return false;
	};
	let end = height;
	while (end > 0 && !shows(0, page, end - 1)) end -= 1;
	let tooWide = false;
	for (let y = 0; y < height && !tooWide; y++) tooWide = shows(page + 2, width, y);
	/** All of a line has the colour of its first dot, or of the dot at `ground`. */
	const plain = (y: number, ground = y * width * 4): boolean => {
		for (let i = y * width * 4; i < (y * width + page) * 4; i++) if (i % 4 < 3 && Math.abs(dots[i] - dots[ground + (i % 4)]) > SAME) return false;
		return true;
	};
	let content = end;
	const lowest = (height - 1) * width * 4;
	if (end === height && plain(height - 1)) while (content > 0 && plain(content - 1, lowest)) content -= 1;
	const result = { reach: end / height, content: content / height, tooWide };
	if (end === 0 || end === height) return result;
	// The line above the lowest one, which may be half white.
	const line = Math.max(0, end - 2) * width * 4;
	if (!plain(line / (width * 4))) return result;
	return { ...result, colour: `rgb(${dots[line]},${dots[line + 1]},${dots[line + 2]})` };
}
