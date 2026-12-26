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
/** The same on a large card, whose letters are smaller, and the width its page lacks (cqi). */
const LARGE = { line: 6.45, gap: 1.8, height: 49, letter: 2.75, narrower: 7 };
/** The quiet last line "+ 3 steps" with its distance, on a small and a large card (cqi). */
const MORE = { small: 8.6, large: 6.6 };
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
 * "Kette reinigen und"). Dots show that something is missing, except after a complete thought
 * (`dots`: always).
 */
export function cutText(text: string, width: number, count: number, letter = POINT_LETTER, dots = false): string {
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
	const complete = !dots && ADDS.has(bare(rest[0])) && !TURNS.test(rest.join(' ')) && /[\p{L}\p{N}]$/u.test(kept[end - 1]);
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
	const counts = points.map(({ text, width }) => lines(text, POINT_LETTER / LETTER, width));
	const shown = howMany(points, counts, height, POINT_LINE, POINT_GAP);
	return points.slice(0, shown).map(({ text }, i) => ({ text, count: counts[i] }));
}

/** How many of these points stand one below the other in full. */
function howMany(points: readonly Point[], counts: number[], height: number, line: number, gap: number): number {
	let left = height;
	const end = points.findIndex(({ extra = 0 }, i) => {
		const room = left - extra - counts[i] * line;
		left = room - gap;
		return room < 0;
	});
	return end < 0 ? points.length : end;
}

/**
 * How many of `points` a small and a large card show in full below a heading of these heights, when
 * there are `total` of them: where some are missing, the last line says so and has its room.
 * `short`: a large card shows more of them when a long one ends with dots after two lines.
 */
export function countSteps(points: readonly Point[], total: number, top: { small: number; large: number }): { small: number; large: number; short: boolean } {
	const shown = (height: number, more: number, letter: number, narrower: number, line: number, gap: number, most = Infinity): number => {
		const counts = points.map(({ text, width }) => Math.min(most, lines(text, letter / LETTER, width - narrower)));
		const all = howMany(points, counts, height, line, gap);
		return all === total ? all : howMany(points, counts, height - more, line, gap);
	};
	const large = (most?: number) => shown(LARGE.height - top.large, MORE.large, LARGE.letter, LARGE.narrower, LARGE.line, LARGE.gap, most);
	const whole = large();
	const most = large(MOST_LINES);
	return { small: shown(PAGE_HEIGHT - top.small, MORE.small, POINT_LETTER, 0, POINT_LINE, POINT_GAP), large: most, short: most > whole };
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
	/** What the cells show on a small and a large card: a long one ends with dots after two lines. */
	cells: { small: string[][]; large: string[][] };
	/** Cells of a small card that end with dots. */
	cuts: number;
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
/** A cell ends after this many lines. */
const CELL_LINES = 2;
/** So many rows a card shows when it cannot show them all; the line below says how many more there are. */
export const SOME_ROWS = 4;
/** Room around that line and between the rows above it (cqi): as usual, else as close as four rows of two lines need it. */
const MORE_GAPS = [
	{ line: 3.4, row: 2 },
	{ line: 1.4, row: 1.3 }
];
/** What a column has besides its longest cell, so that wide letters do not start a second line. */
const SLACK = 2.5;
/** From here on a cell asks for no more width: it ends with dots anyway. */
const ASKS = 32;
/** A cell this long may end with dots, which stand behind its longest word. */
const ENDS = 18;
/** Words from this length on may get a hyphen in a table. */
export const TABLE_BREAK = 12;
/** Up to this many letters ("Per year", "rather high") a cell keeps to one line. */
const WHOLE = 11;

/**
 * Sets a table with all its columns: on one line where letters stay readable, else a long cell runs
 * onto a second line. What has no room then are rows, never the second thing of a comparison.
 * `total`: how many rows there are below the names; when not all of them fit, four are shown.
 */
export function layTable(rows: readonly (readonly string[])[], total = rows.length - 1): TableLook {
	const inner = 88 - TABLE_GAP * (rows[0].length - 1);
	const columns = rows[0].map((_, c) => rows.map((row, i) => ({ text: row[c] ?? '', share: i ? 1 : NAMES })));
	const widest = (size: number, letters: (text: string) => number) =>
		columns.map((cells) => Math.max(1, ...cells.map(({ text, share }) => letters(text) * share * LETTER * WIDE * size)));
	const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
	const named = (size: number, widths: number[]) =>
		rows[0].map((text, c) => cutText(text, widths[c] + 0.01, 2, size * NAMES * WIDE * LETTER));
	const complete = total < rows.length;
	/** What a card should show: every row, else four of them and the line below. */
	const wanted = complete ? rows.length : Math.min(SOME_ROWS + 1, rows.length);
	/**
	 * Rows that stand in full when letters are `row` and `names` times the size, and their padding:
	 * all rows move closer together when that shows every one of them (design: "Trip budget").
	 */
	const count = (size: number, widths: number[], row: number, names: number, mayClose: boolean): { shown: number; pad: number } => {
		const heads = named(size, widths);
		const heights = rows.map((cells, i) => {
			const letter = size * (i ? row : names);
			const most = Math.max(...cells.map((text, c) => lines(i ? text : heads[c], letter * WIDE, widths[c] + 0.01)));
			return Math.min(CELL_LINES, most) * letter * 1.24;
		});
		const gapOf = (shown: number, more: number) =>
			(TABLE_HEIGHT - TABLE_TOP - NAMES_GAP - more - sum(heights.slice(0, shown))) / Math.max(1, shown - 1);
		const pad = (gap: number) => (Math.min(ROW_GAP, gap) - RULE) / 2;
		const all = gapOf(rows.length, 0);
		if (complete && all >= LEAST_ROW_GAP) return { shown: rows.length, pad: pad(all) };
		const offered = Math.min(SOME_ROWS + 1, complete ? rows.length - 1 : rows.length);
		const [usual, close] = MORE_GAPS.map(({ line, row: least }) => {
			const more = size * names * 1.24 + line;
			let shown = offered;
			while (shown > 2 && gapOf(shown, more) < least) shown -= 1;
			return { shown, pad: pad(Math.max(least, gapOf(shown, more))) };
		});
		return mayClose && close.shown > usual.shown ? close : usual;
	};
	const cut = (size: number, widths: number[], row: number) =>
		rows.map((cells, i) =>
			i ? cells.map((text, c) => cutText(text, widths[c] + 0.01, CELL_LINES, size * row * WIDE * LETTER, true)) : named(size, widths)
		);
	const look = (size: number, widths: number[], mayClose: boolean): TableLook => {
		const small = count(size, widths, 1, NAMES, mayClose);
		const large = count(size, widths, 0.78, 0.68, mayClose);
		const cells = { small: cut(size, widths, 1), large: cut(size, widths, 0.78) };
		const cuts = rows.slice(1, small.shown).flatMap((row, i) => row.filter((text, c) => text !== cells.small[i + 1][c])).length;
		return { size, widths, names: named(size, widths), small: small.shown, large: large.shown, pad: small.pad, padLarge: large.pad, cells, cuts };
	};
	const onOneLine = (size: number) => {
		const widths = widest(size, (text) => text.length);
		const rest = inner - sum(widths);
		const slack = Math.min(SLACK, rest / widths.length);
		return rest < 0 ? undefined : look(size, widths.map((width, c) => width + slack + (c ? 0 : rest - slack * widths.length)), false);
	};
	const onTwoLines = (size: number) => {
		const full = widest(size, (text) => Math.min(ASKS, text.length));
		// what is short stays on one line, a very long word gets a hyphen
		const least = widest(size, (text) => text.length <= WHOLE ? text.length : Math.max(...text.split(/\s+/).map((word) => (word.length < TABLE_BREAK ? word.length : 10))) + (text.length > ENDS ? 1 : 0));
		const rest = Math.max(0, inner - sum(least));
		const wanted = sum(full) - sum(least);
		return look(size, least.map((width, c) => width + (wanted > 0 ? (rest * (full[c] - width)) / wanted : 0)).map((width) => Math.max(1, width)), true);
	};
	const oneLine = [7.2, 6.6, 6, 5.5, 5].flatMap((size) => onOneLine(size) ?? []);
	// letters step back a little when every row is seen for it
	if (oneLine.length) return oneLine.find((table) => table.small >= wanted) ?? oneLine.find((table) => table.small > SOME_ROWS) ?? oneLine[0];
	const sizes = [6, 5.5, 5].map(onTwoLines).filter((table) => sum(table.widths) <= inner + 0.05);
	const looks = [...sizes, onTwoLines(4.7)];
	const enough = Math.min(SOME_ROWS + 1, rows.length);
	const isWhole = (table: TableLook) => table.cuts === 0 && table.names.every((name, c) => name === rows[0][c]);
	return looks.find((table) => table.small >= enough && isWhole(table)) ?? looks.find((table) => table.small >= enough) ?? looks.reduce((best, table) => (table.small + table.large > best.small + best.large ? table : best));
}

/** The part of a table that a card shows: which rows (the names of the columns are the first), how many columns, and how they are set. */
export interface WholeTable {
	rows: number[];
	columns: number;
	/** Rows below the names, also the ones left out here. */
	total: number;
	look: TableLook;
}

/**
 * Sets a table so that every word on the card is whole: what has no room is a row or, when hardly a
 * row would be left, the last column. The line below the table says how many rows there are more.
 */
export function wholeTable(rows: readonly (readonly string[])[], total = rows.length - 1): WholeTable {
	const set = (at: number[], columns: number): WholeTable => {
		const cells = at.map((i) => rows[i].slice(0, columns));
		// The number is handed on only when rows are missing: a complete table may close up.
		return { rows: at, columns, total, look: at.length - 1 < total ? layTable(cells, total) : layTable(cells) };
	};
	/** Rows of a set table with a cell that ends with dots on one of the cards that show it. */
	const cut = ({ rows: at, columns, look }: WholeTable): number[] =>
		at.filter((row, i) =>
			rows[row].slice(0, columns).some((text, c) => (i < look.small && look.cells.small[i][c] !== text) || (i < look.large && look.cells.large[i][c] !== text))
		);
	const all = rows.map((_, i) => i);
	const least = Math.min(2, rows.length - 1);
	for (let columns = rows[0].length; columns > 0; columns -= 1) {
		let table = set(all, columns);
		for (let gone = cut(table); !gone.includes(0); gone = cut(table)) {
			if (gone.length === 0) return table;
			const left = table.rows.filter((row) => !gone.includes(row));
			if (left.length - 1 < least) break;
			table = set(left, columns);
		}
	}
	// Not even two cells of the first column are short enough.
	return set(all, rows[0].length);
}

/** All these columns have room on a small card: their names in full, and no more than two cells that end with dots. */
export function hasRoom(names: string[], rows: readonly { cells: string[] }[], total: number): boolean {
	const table = layTable([names, ...rows.map(({ cells }) => cells)], total);
	return table.cuts < 3 && table.small > Math.min(SOME_ROWS - 1, rows.length - 1) && table.names.every((name, c) => name === names[c]);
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
