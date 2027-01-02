/**
 * One large text with small ones above or below it, in a place of fixed height. The small texts take
 * the first of their settings, the large one as much as is left; when that is too little, the small
 * ones take their next setting. So the margins of the place stay free, whatever is written there.
 */
import { fit, linesOf, settled, type Setting } from './fitText';

/** Height of a line in sizes of its letters (`.ip-big` and `.ip-t` in InfoPicture.svelte). */
const BIG_LINE = 1.02;
const SMALL_LINE = 1.25;

export interface Place {
	height: number;
	/** Between two texts. */
	gap: number;
}
export interface Big {
	text: string;
	width: number;
	/** `least`: smaller than this only when the small texts cannot give more room. */
	most: number;
	lines: number;
	least: number;
	/** Height of what stands beside it. */
	beside?: number;
}
export interface Small {
	text?: string;
	width: number;
	settings: [Setting, ...Setting[]];
}
export type Set = ReturnType<typeof settled>;
/** The smallest letters of a large text whose place is too low for it. */
const FLOOR = 12;

export function stacked({ height, gap }: Place, big: Big, ...small: Small[]): { size: number; small: (Set | undefined)[] } {
	const steps = Math.max(1, ...small.map((one) => one.settings.length));
	let result: { size: number; small: (Set | undefined)[] } = { size: big.least, small: [] };
	for (let step = 0; step < steps; step++) {
		const set = small.map(({ text, width, settings }) => {
			if (!text) return undefined;
			const [first, ...others] = settings.slice(Math.min(step, settings.length - 1));
			return settled(text, width, first, ...others);
		});
		const taken = set.reduce((sum, one, i) => sum + (one ? gap + Math.min(one.lines, linesOf(one.text, one.size, small[i].width)) * one.size * SMALL_LINE : 0), 0);
		const room = height - taken;
		const fits = (size: number): boolean => {
			const lines = linesOf(big.text, size, big.width);
			return lines <= big.lines && Math.max(lines * size * BIG_LINE, big.beside ?? 0) <= room;
		};
		let size = fit(big.text, big.most, big.width, big.lines, big.least);
		while (size > FLOOR && !fits(size)) size -= 0.5;
		result = { size, small: set };
		if (size >= big.least && fits(size)) break;
	}
	return result;
}
