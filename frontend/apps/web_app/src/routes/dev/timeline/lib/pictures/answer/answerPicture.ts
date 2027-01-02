/**
 * answerPicture: what a chat's latest answer looks like as the picture of its card.
 *
 * Pure and synchronous, no model call: the layout follows from what the answer contains, and
 * every word drawn is a word of the answer (contract "Third round": nothing is made up).
 * `questionPicture` does the same with the user's own words while there is no answer yet.
 */
import type { DrawnPicture } from '../../core/types';
import { hasRoom } from '../fit';
import { plain, readBlocks, type Block, type ListItem } from './blocks';
import { contentSentences, isCut, isHollow, keyThought, sentences, shorten, thought, together, withoutOpening, withoutRestated, wordCount } from './words';

type Row = NonNullable<DrawnPicture['rows']>[number];
type Part = Omit<DrawnPicture, 'tint'>;
type List = Extract<Block, { kind: 'list' }>;
type Table = Extract<Block, { kind: 'table' }>;

const HEADING_LIMIT = 48;
/** A sentence that leads into a list is a longer kind of heading; it is cut earlier. */
const LEAD_LIMIT = 40;
/** One line of a page. */
const ROW_LIMIT = 28;
/** Behind a term only a short fact is drawn ("open until 22:00"); an explanation is left out. */
const FACT_LIMIT = 18;
const TERM_LIMIT = 26;
/** A point of a list, written in full over two or three lines. */
const POINT_LIMIT = 44;
const MAX_ROWS = 5;
/** A cell ends with dots after two lines on the card; no more of it than that is taken along. */
const CELL_LIMIT = 60;
/** Few points in full say more than many cut ones: no further point after this many words. */
const PAGE_WORDS = 24;
/** Words that stand alone: the key sentence, and at most one more below it. */
const KEY_LIMIT = 80;
const BELOW_LIMIT = 60;
/** Up to this many words an answer counts as short: one figure or phrase can stand for it. */
const SHORT_WORDS = 70;

const UNIT =
	'(?:€|\\$|£|¥|%|°\\s?[CF]?|(?:EUR|USD|CHF|GBP|km/h|mph|km²|m²|cm²|km|cm|mm|mg|kg|ml|kWh|kW|kcal|GB|MB|TB|euros?|dollars?|percent|Prozent|miles?|met(?:er|re)s?|Meter|Kilometer|lit(?:er|re)s?|Liter|hours?|minutes?|seconds?|days?|weeks?|months?|years?|Stunden?|Minuten?|Sekunden?|Tage?n?|Wochen?|Monate?n?|Jahre?n?|Uhr|calories|Kalorien|cups?|m|g|l|h)(?![\\p{L}\\p{N}]))';
const DIGITS = "\\d(?:[\\d.,'  ]*\\d)?(?: \\d{3})*";
const FIGURE = new RegExp(
	`(?:[€$£¥]\\s?${DIGITS}|${DIGITS}(?:\\s?[–-]\\s?${DIGITS})?\\s?${UNIT})`,
	'gu'
);
const BARE_FIGURE = new RegExp(`^[~≈]?\\s?[€$£¥]?\\s?${DIGITS}(?:\\s?[\\p{L}%°€$£¥²/]+){0,2}$`, 'u');
/** Words that lead up to a figure at the end of a sentence. */
const LEAD_UP =
	/[\s,]*(?:\b(?:is|are|was|costs?|equals|comes to|about|around|roughly|approximately|exactly|only|ist|sind|kostet|kosten|beträgt|betragen|dauert|etwa|rund|ungefähr|circa|ca\.|genau|nur)|[=≈~:])\s*$/i;
const BOLD = /(?:\*\*|__)(?=\S)(.+?)(?:\*\*|__)/g;
const QUOTED = /["“„«]([^"“”„«»]{2,140})["”“»]/g;
export const NUMBERED_HEADING =
	/^((?:(?:step|day|week|part|phase|tag|schritt|woche|teil)\s+)?\d{1,2})(?:\s*[.):–—-]\s*|\s+)(.*)$/i;

/** Splits a point into its term and the rest: "**Passport**: valid for six months". */
function point(item: ListItem): Row {
	const lead = /^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*(.*)$/.exec(item.raw);
	const text = plain(item.raw);
	const colon = /^([^:.!?]{2,28}?)(?::| [–—-]) +(.+)$/.exec(text);
	const state = item.done === undefined ? {} : { done: item.done };
	const [term, rest] = lead
		? [plain(lead[1]), plain(lead[2])]
		: colon
			? [colon[1].trim(), colon[2]]
			: ['', ''];
	const tail = rest.replace(/^[\s:–—,.-]+/, '').replace(/\.$/, '');
	if (!term || (lead && wordCount(term) > 6)) return { cells: [thought(text, POINT_LIMIT)], ...state };
	const name = shorten(term, TERM_LIMIT);
	if (!tail || tail.length > FACT_LIMIT) return { cells: [shorten(term, ROW_LIMIT)], ...state };
	return { cells: [name, tail], ...state };
}

/** The points a page has room for: in full where possible, and never a step left out in between. */
function pointsOf(rows: Row[], ordered: boolean): Row[] {
	const full = rows.filter((row) => !row.cells.some(isCut));
	const kept = !ordered && full.length >= 3 ? full : rows;
	let words = 0;
	return kept
		.slice(0, MAX_ROWS)
		.filter((row, k) => (words += wordCount(row.cells.join(' '))) <= PAGE_WORDS || k < 2);
}

/** The sentence below the key sentence; one that would have to be cut is left out. */
function below(text: string | undefined): Pick<Part, 'rows'> {
	const said = text ? thought(text, BELOW_LIMIT) : '';
	return said && !isCut(said) ? { rows: [{ cells: [said] }] } : {};
}

/**
 * First column and what is compared, with the real column names: three things when they fit, else
 * the two with the shortest cells. The rows are the first ones in their order, as many as the
 * design's "Trip budget" has; `total` says how many there are.
 */
function tableOf(table: Table): Pick<Part, 'layout' | 'rows' | 'total'> {
	const width = table.header.length;
	const filled = table.rows.map((row) => ({ cells: row.map(plain), strong: row.some((cell) => /\*\*.+\*\*/.test(cell)) })).filter((row) => row.cells.some(Boolean));
	const total = filled.length;
	const longest = (col: number) => Math.max(...filled.map((row) => (row.cells[col] ?? '').length));
	const others = Array.from({ length: width - 1 }, (_, k) => k + 1).filter((col) => filled.some((row) => row.cells[col]));
	const marks = filled.some((row) => row.strong) && !filled.every((row) => row.strong);
	const pick = (cols: number[], row: string[]): string[] => [0, ...cols].map((col) => shorten(row[col] ?? '', CELL_LIMIT));
	const rowsOf = (cols: number[]): Row[] =>
		filled.slice(0, MAX_ROWS).map((row) => ({ cells: pick(cols, row.cells), ...(marks && row.strong ? { strong: true } : {}) }));
	const drawn = (cols: number[]) => ({ names: pick(cols, table.header.map(plain)), rows: rowsOf(cols) });
	const all = drawn(others);
	const compact = others.filter((col) => longest(col) <= 9);
	const two = compact.length >= 2 ? compact.slice(0, 2) : [...others].sort((a, b) => longest(a) - longest(b)).slice(0, 2).sort((a, b) => a - b);
	const { names, rows } = others.length === 3 && hasRoom(all.names, all.rows, total) ? all : drawn(two);
	return { layout: 'table', rows: [{ cells: names }, ...rows], ...(total > rows.length ? { total } : {}) };
}

/** The first lines that do something: imports and comments step back when enough follows. */
function realLines(code: string): string {
	const lines = code.replace(/\t/g, '  ').split('\n').filter((line) => line.trim());
	const quiet = /^\s*(?:\/\/|#(?!include)|\/?\*|"""|import\b|from\s+\S+\s+import\b|using\b|package\b|<!--|<\?|<!doctype)/i;
	const start = lines.findIndex((line) => !quiet.test(line));
	const kept = start > 0 && lines.length - start >= 2 ? lines.slice(start) : lines;
	const shown = kept.slice(0, 8);
	const indent = Math.min(...shown.map((line) => /^\s*/.exec(line)![0].length));
	return shown.map((line) => line.slice(indent)).join('\n');
}

/** Heading of the block at `index`: the title of the answer, else the nearest line before it. */
function headingFor(blocks: Block[], index: number): string | undefined {
	const before = blocks.slice(0, index);
	const headings = before.filter((block) => block.kind === 'heading');
	const title = headings[0];
	const nearest = headings[headings.length - 1];
	const pick = title && nearest && title.level < nearest.level ? title : nearest;
	if (pick) return thought(plain(pick.raw).replace(/^\d+[.)]\s*/, ''), HEADING_LIMIT);
	for (const block of [...before].reverse()) {
		if (block.kind !== 'text') continue;
		const said = contentSentences(plain(block.raw), true);
		if (!said.length) continue;
		// half a lead says nothing the points do not say; they get its room
		const lead = thought(said[said.length - 1], LEAD_LIMIT);
		return isCut(lead) ? undefined : lead;
	}
	return undefined;
}

function figureOf(said: string[], raws: string[]): Part | undefined {
	const bold = raws
		.flatMap((raw) => [...raw.matchAll(BOLD)].map((match) => plain(match[1]).replace(/[.:]$/, '')))
		.filter((text) => text.length <= 18 && BARE_FIGURE.test(text) && !/^(?:19|20)\d\d$/.test(text));
	const main = said[0] ?? '';
	const inMain = [...main.matchAll(FIGURE)].map((match) => match[0].trim());
	const figure = bold[bold.length - 1] ?? inMain[inMain.length - 1];
	if (!figure || figure.length > 18) return undefined;
	const sentence = said.find((entry) => entry.includes(figure));
	if (!sentence) return undefined;
	let about = sentence.replace(/[.!]+$/, '');
	if (about.endsWith(figure)) {
		let lead = about.slice(0, -figure.length);
		while (LEAD_UP.test(lead)) lead = lead.replace(LEAD_UP, '');
		if (wordCount(lead) >= 2) about = lead.trim();
	}
	return about === figure
		? { layout: 'number', figure }
		: { layout: 'number', figure, heading: keyThought(about, KEY_LIMIT) };
}

/** Short answers around one phrase: a translation, a slogan, a name. */
function phraseOf(said: string[], raws: string[], words: number): Part | undefined {
	const fits = (text: string) => wordCount(text) > 1 || (words <= 25 && text.length > 2);
	const text = raws.map(plain).join('\n');
	const quoted = [...text.matchAll(QUOTED)].map((match) => match[1].trim()).find(fits);
	const bold = raws
		.flatMap((raw) => [...raw.matchAll(BOLD)].map((match) => plain(match[1]).replace(/^["“„«]|["”“»:.]+$/g, '')))
		.find((entry) => entry.length <= 90 && fits(entry));
	const found = quoted ?? bold;
	if (!found) return undefined;
	const phrase = !quoted && isHollow(found) ? (said.find((entry) => entry.startsWith(found)) ?? found) : found;
	const bare = (entry: string) => entry.replace(/["“”„«».!]/g, '').trim();
	// a phrase of two sentences is split in `said`: neither half is said a second time below it
	const rest = said.find((entry) => !bare(phrase).includes(bare(entry)));
	return {
		layout: quoted ? 'quote' : 'text',
		heading: keyThought(phrase, KEY_LIMIT),
		...below(rest)
	};
}

function numberedHeadings(blocks: Block[]): Part | undefined {
	const found = blocks.flatMap((block, index) => {
		const match = block.kind === 'heading' ? NUMBERED_HEADING.exec(plain(block.raw)) : null;
		return match && match[2] ? [{ index, label: match[1], text: match[2] }] : [];
	});
	if (found.length < 2) return undefined;
	const title = headingFor(blocks, found[0].index);
	return {
		layout: 'steps',
		...(title ? { heading: title } : {}),
		rows: pointsOf(
			found.map(({ label, text }) => ({
				cells: /^\d+$/.test(label) ? [thought(text, POINT_LIMIT)] : [label, thought(text, POINT_LIMIT - 6)]
			})),
			true
		)
	};
}

function listOf(blocks: Block[]): Part | undefined {
	const lists = blocks.filter((block): block is List => block.kind === 'list' && block.items.length >= 2);
	const list = lists.find((entry) => entry.items.length >= 3) ?? lists[0];
	if (list) {
		const heading = headingFor(blocks, blocks.indexOf(list));
		return {
			layout: list.ordered ? 'steps' : 'list',
			...(heading ? { heading } : {}),
			rows: pointsOf(list.items.map(point), list.ordered)
		};
	}
	// paragraphs that each open with a bold term are a list in all but name
	const terms = blocks.filter(
		(block) => block.kind === 'text' && /^\*\*[^*]{2,40}\*\*\s*[:–—-]|^\*\*[^*]{2,40}:\*\*/.test(block.raw)
	) as Extract<Block, { kind: 'text' }>[];
	if (terms.length >= 3) {
		const heading = headingFor(blocks, blocks.indexOf(terms[0]));
		return { layout: 'list', ...(heading ? { heading } : {}), rows: pointsOf(terms.map(point), false) };
	}
	return undefined;
}

function sectionsOf(blocks: Block[]): Part | undefined {
	const headings = blocks.filter((block) => block.kind === 'heading');
	const deepest = Math.max(0, ...headings.map((block) => block.level));
	const sections = headings.filter((block) => block.level === deepest);
	// "Decisions", "Next steps": such headings say less than the sentences below them
	const said = sections.reduce((sum, block) => sum + wordCount(plain(block.raw)), 0);
	if (sections.length < 3 || said < sections.length * 3) return undefined;
	const heading = headingFor(blocks, blocks.indexOf(sections[0]));
	return {
		layout: 'list',
		...(heading ? { heading } : {}),
		rows: pointsOf(sections.map((block) => ({ cells: [thought(plain(block.raw), POINT_LIMIT)] })), false)
	};
}

/** Names and terms a longer answer sets in bold: what it is about, without the sentences around. */
function termsOf(blocks: Block[], raws: string[]): Part | undefined {
	const found = raws
		.flatMap((raw) => [...raw.matchAll(BOLD)].map((match) => plain(match[1]).replace(/[.:,;]+$/, '')))
		.filter((text) => text.length > 2 && text.length <= ROW_LIMIT && wordCount(text) <= 4);
	const terms = [...new Set(found)];
	if (terms.length < 3) return undefined;
	const first = blocks.findIndex((block) => block.kind === 'text' && block.raw.includes(terms[0]));
	const heading = headingFor(blocks, first);
	return {
		layout: 'list',
		...(heading ? { heading } : {}),
		rows: terms.slice(0, MAX_ROWS).map((text) => ({ cells: [text] }))
	};
}

function wordsOf(blocks: Block[]): Part {
	const heading = blocks.find((block) => block.kind === 'heading');
	let said = blocks
		.filter((block) => block.kind === 'text' || block.kind === 'quote')
		.filter((block, _, all) => all.length === 1 || !/:\**\s*$/.test(block.raw))
		.flatMap((block) => contentSentences(plain(block.raw)));
	if (!heading) said = together(said);
	const lead = heading ? plain(heading.raw) : said.shift();
	const fallback = blocks
		.map((block) => ('raw' in block ? plain(block.raw) : block.kind === 'list' ? plain(block.items[0].raw) : ''))
		.find(Boolean);
	const key = lead ?? fallback;
	return {
		layout: 'text',
		...(key ? { heading: heading ? thought(key, HEADING_LIMIT) : keyThought(key, KEY_LIMIT) } : {}),
		...below(said[0])
	};
}

function choose(blocks: Block[]): Part {
	const raws = blocks.flatMap((block) => (block.kind === 'text' || block.kind === 'quote' ? [block.raw] : []));
	const telling = raws.filter((raw) => !/:\**\s*$/.test(raw));
	const said = together((telling.length ? telling : raws).flatMap((raw) => contentSentences(plain(raw))));
	const prose = said.reduce((sum, entry) => sum + entry.length, 0);
	const items = blocks.reduce((sum, block) => sum + (block.kind === 'list' ? block.items.length : 0), 0);

	const code = blocks.find((block) => block.kind === 'code');
	if (code && (code.code.length >= prose * 0.35 || blocks.indexOf(code) <= 1)) {
		const heading = headingFor(blocks, blocks.indexOf(code));
		return { layout: 'code', ...(heading ? { heading } : {}), code: realLines(code.code) };
	}
	const table = blocks.find((block): block is Table => block.kind === 'table' && block.rows.length >= 2);
	if (table) {
		const heading = headingFor(blocks, blocks.indexOf(table));
		return { ...(heading ? { heading } : {}), ...tableOf(table) };
	}
	const words = wordCount(raws.map(plain).join(' '));
	const short = words <= SHORT_WORDS && items < 3 && !blocks.some((block) => block.kind === 'heading');
	const listed = numberedHeadings(blocks) ?? (items >= 3 || words <= 200 ? listOf(blocks) : undefined);
	if (short) {
		const brief = figureOf(said, raws) ?? listed ?? phraseOf(said, raws, words);
		if (brief) return brief;
	}
	const quote = blocks.find((block) => block.kind === 'quote');
	if (quote && !listed) {
		const first = sentences(plain(quote.raw))[0];
		return { layout: 'quote', heading: thought(withoutOpening(first) || first, KEY_LIMIT) };
	}
	return listed ?? sectionsOf(blocks) ?? termsOf(blocks, raws) ?? wordsOf(blocks);
}

/** The latest answer of a chat as a picture. `tint` is the seed of its calm colour. */
export function answerPicture(markdown: string, tint: string): DrawnPicture {
	const said = withoutRestated(markdown);
	// It has only said the question again so far: the title of the chat stands alone.
	if (!said && markdown.trim()) return { layout: 'text', titled: true, tint };
	return { ...choose(readBlocks(said)), tint };
}

/** The title of a chat whose messages say nothing that could be shown. */
export function questionPicture(text: string, tint: string): DrawnPicture {
	const said = readBlocks(text)
		.filter((block) => block.kind === 'text' || block.kind === 'heading' || block.kind === 'quote')
		.flatMap((block) => sentences(plain(block.raw)));
	const asked = said.find((entry) => /[?？]$/.test(entry)) ?? said.find((entry) => withoutOpening(entry)) ?? said[0];
	if (!asked) return { layout: 'question', tint };
	const mark = /[?？]$/.test(asked) ? '?' : '';
	const words = shorten(withoutOpening(asked.replace(/[?？]$/, '')) || asked, KEY_LIMIT);
	return { layout: 'question', heading: words.endsWith('…') ? words : words + mark, tint };
}
