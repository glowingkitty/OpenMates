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
	const result = { reach: end / height, tooWide };
	if (end === 0 || end === height) return result;
	// The line above the lowest one, which may be half white.
	const line = Math.max(0, end - 2) * width * 4;
	for (let i = 4; i < page * 4; i++) if (i % 4 < 3 && Math.abs(dots[line + i] - dots[line + (i % 4)]) > SAME) return result;
	return { ...result, colour: `rgb(${dots[line]},${dots[line + 1]},${dots[line + 2]})` };
}
