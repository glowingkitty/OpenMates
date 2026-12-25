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

/** One written line of a point and the gap below it, and the height of a small card's page (cqi). */
const POINT_LINE = 8.93;
const POINT_GAP = 1.5;
const PAGE_HEIGHT = 49.8;
/** Average width of a point's letter (cqi): regular weight, so narrower than the bold ones above. */
const POINT_LETTER = 3.8;
/** A point is read at a glance: never more lines than this on a small card. */
const MOST_LINES = 2;

/** Words that say nothing at the end of a cut point (English, German, Spanish, French). */
const SMALL = new Set(
	(
		'a an and are as at be between but by for from if in into is it its of on or some than that the their then these this to too very with your ' +
		'aber alle als am an auch auf aus bei beim das dass dem den der des die du durch ein eine einem einen einer eines einigen etwas euch für ganz gegen ihr ihre im in ins ist mehr mit nach nicht noch oder ohne sehr sich sie sind so über um und unter vom von vor weniger wenn wie zu zum zur zwischen ' +
		'al con cuando de del el en entre es la las lo los más muy o para pero por que se si sin sobre su sus un una unos y ' +
		'au aux avec ce ces dans des du en est et le les leur ou par pas plus pour qui sa ses son sur un une'
	).split(' ')
);
/** What follows one of these only adds to a thought that is complete without it. */
const ADDS = new Set(['and', 'und', 'sowie', 'y', 'e', 'et']);
/** A rest with one of these can turn the thought around, so it is never dropped in silence. */
const TURNS =
	/(?<!\p{L})(?:not?|never|only|if|unless|until|but|without|except|before|after|nicht|kein\p{L}*|nie|nur|wenn|falls|bis|aber|ohne|außer|bevor|vor|nach|sin|nunca|solo|sólo|si|pero|salvo|antes|después|ne|pas|jamais|sans|sauf|mais|avant|après|seulement)(?!\p{L})/iu;

const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * `text` on at most `count` lines, for letters of width `letter` (cqi): in full when it fits, else
 * as many whole words as fit, never ending in one that says nothing ("Kette reinigen", not
 * "Kette reinigen und"). Dots show that something is missing, except after a complete thought.
 */
export function cutText(text: string, width: number, count: number, letter = POINT_LETTER): string {
	const size = letter / LETTER;
	if (lines(text, size, width) <= count) return text;
	const words = text.split(/\s+/);
	let end = words.length - 1;
	while (end > 0 && lines(`${words.slice(0, end).join(' ')}…`, size, width) > count) end -= 1;
	while (end > 1 && (SMALL.has(bare(words[end - 1])) || !bare(words[end - 1]))) end -= 1;
	const kept = words.slice(0, end);
	// "§ 7" or nothing is left before a long word: then the line itself ends it
	if (!kept.some((word) => /\p{L}{3}/u.test(word))) return text;
	const rest = words.slice(end);
	const complete = ADDS.has(bare(rest[0])) && !TURNS.test(rest.join(' ')) && /[\p{L}\p{N}]$/u.test(kept[end - 1]);
	return complete ? kept.join(' ') : `${kept.join(' ').replace(/[\s,;:.(–—-]+$/, '')}…`;
}

/** A point before it is laid out: its words, the width they have, and height it takes besides (cqi). */
export interface Point {
	text: string;
	width: number;
	extra?: number;
}

/**
 * The points a small card shows below a heading of height `top`: in full, on up to two lines,
 * as long as there is room. Whole points come before many, so the list ends rather than cutting
 * a third one; only to show at least two is a point set shorter than it needs. `whole`: never
 * cut, not even then.
 */
export function layPoints(points: readonly Point[], top: number, whole = false): { text: string; count: number }[] {
	const height = PAGE_HEIGHT - top;
	if (whole) return layWhole(points, height);
	const lay = (most: number) => {
		const shown: { text: string; count: number }[] = [];
		let left = height;
		for (const { text, width, extra = 0 } of points) {
			const free = Math.floor((left - extra) / POINT_LINE);
			const need = Math.min(most, lines(text, POINT_LETTER / LETTER, width));
			if (free < 1 || (need > free && shown.length > 1)) break;
			const count = Math.min(need, free);
			shown.push({ text: cutText(text, width, count), count });
			left -= extra + count * POINT_LINE + POINT_GAP;
		}
		return shown;
	};
	const shown = lay(MOST_LINES);
	return shown.length < Math.min(2, points.length) ? lay(1) : shown;
}

function layWhole(points: readonly Point[], height: number): { text: string; count: number }[] {
	const shown: { text: string; count: number }[] = [];
	let left = height;
	for (const { text, width, extra = 0 } of points) {
		const count = lines(text, POINT_LETTER / LETTER, width);
		if (extra + count * POINT_LINE > left) break;
		shown.push({ text, count });
		left -= extra + count * POINT_LINE + POINT_GAP;
	}
	return shown;
}

/**
 * "Day 1", "12 Mar": a first cell this short stands before its text. A step keeps its number
 * unless the label has one itself: "Thyme (Thymus vulgaris)" is the second step, not a label.
 */
export const isLabel = (layout: string, cells: readonly string[]): boolean =>
	cells.length === 2 && cells[0].length <= 8 && (layout !== 'steps' || /\d/.test(cells[0]));

/** How a table is set: letter size, share of every column, and the rows that stand on a small and a large card in full, the row of names included. */
export interface TableLook {
	size: number;
	widths: number[];
	/** Column names on at most two lines. */
	names: string[];
	small: number;
	large: number;
	/** Space above and below the words of a row on a small and a large card (cqi). */
	pad: number;
	padLarge: number;
}

/** Height of a table's card that rows may fill, and what the row of names takes besides its letters (cqi). */
const TABLE_HEIGHT = 61.5;
const TABLE_TOP = 7.5;
const NAMES_GAP = 2.8;
/** A row besides its letters: as drawn for a few rows, and the least when more of them share the card. */
const ROW_GAP = 5.3;
const LEAST_ROW_GAP = 2;
/** The line below a row, part of its gap. */
const RULE = 0.3;

/** Gap between two columns (cqi), as in the styles. */
export const TABLE_GAP = 3.6;
/** Column names are set a little smaller. */
const NAMES = 0.86;
/** Cells are single words, often with wide letters: they get this much more room than running text. */
const WIDE = 1.1;
/** Words from this length on may get a hyphen in a table. */
export const TABLE_BREAK = 12;

/**
 * Sets a table with all its columns: on one line where letters stay readable, else a long cell runs
 * onto a second line. What has no room then are rows, never the second thing of a comparison.
 */
export function layTable(rows: readonly (readonly string[])[]): TableLook {
	const inner = 88 - TABLE_GAP * (rows[0].length - 1);
	const columns = rows[0].map((_, c) => rows.map((row, i) => ({ text: row[c] ?? '', share: i ? 1 : NAMES })));
	const widest = (size: number, letters: (text: string) => number) =>
		columns.map((cells) => Math.max(1, ...cells.map(({ text, share }) => letters(text) * share * LETTER * WIDE * size)));
	const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
	const named = (size: number, widths: number[]) =>
		rows[0].map((text, c) => cutText(text, widths[c] + 0.01, 2, size * NAMES * WIDE * LETTER));
	/**
	 * Rows that stand in full when letters are `row` and `names` times the size, and their padding:
	 * all rows move closer together when that shows every one of them (design: "Trip budget").
	 */
	const count = (size: number, widths: number[], row: number, names: number): { shown: number; pad: number } => {
		const heads = named(size, widths);
		const heights = rows.map((cells, i) => {
			const letter = size * (i ? row : names);
			return Math.max(...cells.map((text, c) => lines(i ? text : heads[c], letter * WIDE, widths[c] + 0.01))) * letter * 1.24;
		});
		const shared = (TABLE_HEIGHT - TABLE_TOP - NAMES_GAP - sum(heights)) / Math.max(1, rows.length - 1);
		const gap = shared >= LEAST_ROW_GAP ? Math.min(ROW_GAP, shared) : ROW_GAP;
		let used = TABLE_TOP;
		let shown = 0;
		for (const [i, height] of heights.entries()) {
			used += height + (i ? gap : NAMES_GAP);
			if (used > TABLE_HEIGHT + 0.01 && i > 1) break;
			shown += 1;
		}
		return { shown, pad: (gap - RULE) / 2 };
	};
	const look = (size: number, widths: number[]): TableLook => {
		const small = count(size, widths, 1, NAMES);
		const large = count(size, widths, 0.78, 0.68);
		return { size, widths, names: named(size, widths), small: small.shown, large: large.shown, pad: small.pad, padLarge: large.pad };
	};
	const onOneLine = (size: number) => {
		const widths = widest(size, (text) => text.length);
		const rest = inner - sum(widths);
		return rest < 0 ? undefined : look(size, [widths[0] + rest, ...widths.slice(1)]);
	};
	const onTwoLines = (size: number) => {
		const full = widest(size, (text) => text.length);
		// a very long word gets a hyphen
		const least = widest(size, (text) => Math.max(...text.split(/\s+/).map((word) => (word.length < TABLE_BREAK ? word.length : 10))));
		const rest = Math.max(0, inner - sum(least));
		const wanted = sum(full) - sum(least);
		return look(size, least.map((width, c) => width + (wanted > 0 ? (rest * (full[c] - width)) / wanted : 0)).map((width) => Math.max(1, width)));
	};
	const oneLine = [7.2, 6.6, 6, 5.5, 5].flatMap((size) => onOneLine(size) ?? []);
	// letters step back a little when every row is seen for it
	if (oneLine.length) return oneLine.find((table) => table.small === rows.length) ?? oneLine[0];
	const enough = Math.min(4, rows.length);
	const sizes = [6, 5.5, 5].map(onTwoLines).filter((table) => sum(table.widths) <= inner + 0.05);
	return sizes.find((table) => table.small >= enough) ?? onTwoLines(4.7);
}

/** The rows of a table that stand in full, with every column and readable letters; undefined when fewer than two do. */
export function wholeRows<T extends { cells: string[] }>(names: string[], rows: readonly T[]): T[] | undefined {
	const kept: T[] = [];
	for (const row of rows) {
		const table = layTable([names, ...kept.map(({ cells }) => cells), row.cells]);
		const whole = table.size >= 5 && table.small === kept.length + 2 && table.names.every((name, c) => name === names[c]);
		if (whole) kept.push(row);
	}
	return kept.length >= 2 ? kept : undefined;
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
