/**
 * How large a text can be set so that it fits its place. Worked out from the widths of the letters,
 * without measuring on the screen, so a picture stands there in its final size at once.
 */
const LETTER = 0.6;

/** Width of a text in average letters. */
export const wide = (text: string): number =>
	[...text].reduce((sum, letter) => sum + (
		/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(letter) ? 1.75
			: /[.,:;'’|!iIlj ]/.test(letter) ? 0.55
				: /[mwMW%@]/.test(letter) ? 1.45
					: /[A-Z0-9]/.test(letter) ? 1.1 : 1), 0);

/** Where a line may end: after a word, or after a hyphen that is written in it (Kartoffel-Zucchini-Auflauf). */
const partsOf = (text: string): string[] => text.match(/[^\s–-]+[–-]*\s*|[–-]+\s*/g) ?? [];

/** How many lines a text takes when it breaks there, as the browser does. */
export function linesOf(text: string, size: number, width: number): number {
	const room = width / (size * LETTER);
	let lines = 1;
	let used = 0;
	for (const part of partsOf(text)) {
		const word = wide(part.trimEnd());
		if (used && used + word > room) {
			lines += 1;
			used = 0;
		}
		used += word + (part.endsWith(' ') ? wide(' ') : 0);
	}
	return lines;
}

/**
 * The largest size up to `most` at which the text fits `width` on `lines` lines, not below `least`.
 * No word is ever broken: a single word that is too long at `least` makes the letters still smaller.
 */
export function fit(text: string, most: number, width: number, lines = 1, least = 13): number {
	const longest = Math.max(...partsOf(text).map((part) => wide(part.trimEnd())), 0.5);
	const whole = Math.min(most, width / (longest * LETTER));
	let size = whole;
	while (size > least && linesOf(text, size, width) > lines) size -= 1;
	return Math.floor(Math.max(Math.min(least, whole), size) * 2) / 2;
}

/** The text as far as it fits on `lines` lines: it ends after a whole word or a written hyphen, never inside a word. */
export function shorten(text: string, size: number, width: number, lines: number): string {
	if (linesOf(text, size, width) <= lines) return text;
	const all = partsOf(text.trim());
	while (all.length > 1) {
		all.pop();
		const short = `${all.join('').replace(/[\s,;:–-]+$/, '')}…`;
		if (linesOf(short, size, width) <= lines) return short;
	}
	return text;
}

/** How a text may stand: its largest size, its lines, and the smallest size for them. */
export type Setting = [most: number, lines: number, least: number];

/** The first setting that holds the whole text; only when none does, the last one with the text shortened. */
export function settled(text: string, width: number, ...settings: [Setting, ...Setting[]]): { text: string; size: number; lines: number } {
	let set = { text, size: 0, lines: 0 };
	for (const [most, lines, least] of settings) {
		const size = fit(text, most, width, lines, least);
		set = { text: shorten(text, size, width, lines), size, lines };
		if (set.text === text) break;
	}
	return set;
}

/** The size of a text that may take as many lines as it needs: only a word that is too long makes it smaller. */
export const words = (text: string, size: number, width: number): number => fit(text, size, width, Infinity, size);
