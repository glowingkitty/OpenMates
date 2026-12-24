/**
 * Letter sizes of a drawn picture, in hundredths of its width (cqi). Text is set as large as its
 * length allows, so short words fill the card and long ones still end inside it.
 */

/** Average letter width of the interface font, bold, as a share of the letter size. */
const LETTER = 0.57;
const LINE = 1.17;

/** How many lines `text` takes at this size. */
export function lines(text: string, size: number, width: number): number {
	const perLine = Math.max(1, Math.floor(width / (LETTER * size)));
	let count = 1;
	let used = 0;
	for (const word of text.split(/\s+/)) {
		if (used && used + 1 + word.length > perLine) {
			count += 1;
			used = 0;
		}
		used += (used ? 1 : 0) + word.length;
		// a word longer than the line breaks inside
		while (used > perLine) {
			count += 1;
			used -= perLine;
		}
	}
	return count;
}

/** The largest of `sizes` at which `text` fits the box without breaking a word; else the last. */
export function fitted(text: string, width: number, height: number, sizes: readonly number[]): number {
	const longest = Math.max(...text.split(/\s+/).map((word) => word.length));
	return (
		sizes.find(
			(size) => longest * LETTER * size <= width && lines(text, size, width) * size * LINE <= height
		) ?? sizes[sizes.length - 1]
	);
}

const VOWEL = 'aeiouyäöüáéíóúàèìòùâêîôû';
/**
 * Places where a syllable can start: before one consonant (or letters read as one, like "sch")
 * and a vowel, never between the letters read as one.
 */
const BREAK = new RegExp(
	`(?<=\\p{L})(?<!s(?=ch)|sc(?=h)|[cpst](?=h)|c(?=k)|s(?=t))(?=(?:sch|ch|ph|th|sh|ck|qu|st|(?![${VOWEL}])\\p{L})[${VOWEL}])`,
	'giu'
);

const UNIT = 'kg|mg|g|ml|cl|l|km/h|km|cm|mm|m|h|min|s|MP|GB|MB|TB|Uhr|kWh|kW|W|V|°C|°|€|\\$|£|¥|%';
/** A number and its unit ("300 ml", "799 €", "§ 7") never part at the end of a line. */
const NUMBER_UNIT = new RegExp(`(\\d) (?=(?:${UNIT})(?![\\p{L}\\p{N}]))|([€$£¥§]) (?=\\d)`, 'gu');

/**
 * Prepares text for narrow lines: a hyphen may stand inside words of at least `from` letters
 * ("Lohnsteuerbescheinigung"), and a number keeps its unit. The words stay as they are.
 */
export function breakable(text: string, from = 15): string {
	return text.replace(NUMBER_UNIT, '$1$2\u00a0').replace(/\p{L}{12,}/gu, (word) =>
		word.length < from
			? word
			: word.replace(BREAK, (_, at: number) => (at >= 4 && word.length - at >= 4 ? '\u00ad' : ''))
	);
}
