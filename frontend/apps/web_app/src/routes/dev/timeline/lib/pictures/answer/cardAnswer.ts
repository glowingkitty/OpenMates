/**
 * cardAnswer: what a chat's answers look like on its card. A table, code or a figure is drawn as
 * it is. Any other answer is its short title and at most three points that make sense alone:
 * whole list items, headings or names set in bold, else the short complete sentence it opens with.
 * Nothing is cut, and in doubt an answer is its title alone (owner, 25 Dec).
 */
import type { DrawnPicture } from '../../core/types';
import { lines } from '../fit';
import { answerPicture, NUMBERED_HEADING } from './answerPicture';
import { plain, readBlocks, type Block, type ListItem } from './blocks';
import { contentSentences, isCut, isHollow, sentences, withoutLoneQuote, withoutOpening, withoutRestated, wordCount } from './words';

type Row = NonNullable<DrawnPicture['rows']>[number];
type Points = Pick<DrawnPicture, 'layout' | 'total'> & { rows: Row[] };

export const MOST_POINTS = 3;
/** Longest title of an answer; a longer heading is a sentence. */
const TITLE_LIMIT = 44;
/** A fact this short stands beside its term ("open until 22:00"). */
const FACT_LIMIT = 18;
/** Lines of a small card a point may take, and a sentence, which often stands there alone. */
const POINT_LINES = 2;
const SENTENCE_LINES = 3;
/** Letter size and width of a point on a small card (cqi), as in DrawnPic. */
const LETTERS = 6.67;
const WIDTH = 68;

const BOLD = /(?:\*\*|__)(?=\S)(.+?)(?:\*\*|__)/g;
/** Opens a part of a sentence, never a name or a topic. */
const DANGLING =
	/^(?:about|after|although|and|as|at|because|before|but|by|for|from|if|in|of|on|or|since|so|then|though|to|when|while|with|without|aber|als|am|an|auf|aus|bei|beim|bevor|da|dann|falls|für|im|in|mit|nach|nachdem|ob|oder|ohne|sobald|und|von|vor|weil|wenn|während|zu|zum|zur|a|con|cuando|de|desde|en|para|pero|por|si|sin|y|avec|dans|depuis|pour|quand|sans|sur)(?![\p{L}\p{N}])/iu;
/** Refers to something said before it. */
const REFERS =
	/^(?:it|its|they|their|them|he|she|this|that|these|those|there|then|also|however|instead|otherwise|both|and|but|or|so|es|er|sie|ihr|ihre|dies\p{L}*|das|dort|dann|damit|dadurch|dafür|dabei|deshalb|daher|darum|darin|danach|auch|jedoch|sonst|beide\p{L}*|und|aber|oder|also|esto|eso|también|pero|entonces|cela|ça|ils|elles|mais|aussi|alors)(?![\p{L}\p{N}])/iu;
/** Headings of any answer; they name no content. */
const GENERIC =
	/^(?:introduction|overview|summary|conclusion|background|notes?|details|examples?|decisions|open points|next steps?|next meeting|key (?:points|takeaways)|tl;?dr|sources|references|einleitung|überblick|übersicht|zusammenfassung|fazit|hintergrund|hinweise?|beispiele?|entscheidungen|offene punkte|nächste schritte|quellen)$/i;

const fits = (text: string, most: number): boolean => lines(text, LETTERS, WIDTH) <= most;
const bare = (text: string): string => withoutLoneQuote(plain(text).replace(/[\s.:;,–—-]+$/, '').replace(/^[\s:;,–—-]+/, ''));

/** A name without the note in brackets behind it, when both together are long: "Thyme (Thymus vulgaris)". */
function named(text: string): string {
	const name = /^(.{2,}?)\s*\([^()]*\)$/.exec(text)?.[1];
	return name && !fits(text, 1) ? name : text;
}

/** A name or a topic that says something without the words behind it. */
const topic = (text: string): string | undefined =>
	/\p{L}{2}/u.test(text) && !DANGLING.test(text) && !GENERIC.test(text) && !isHollow(text) && fits(text, POINT_LINES) ? text : undefined;

/**
 * One item as a whole point: its term, with a short fact beside it, else all of it. `ordered`: a
 * step may be longer, since the ones behind it would be lost with it; a card shows it where it fits.
 */
function pointOf(item: ListItem, ordered: boolean): Row | undefined {
	const state = item.done === undefined ? {} : { done: item.done };
	const all = bare(item.raw);
	const bold = /^\s*(?:\*\*|__)(.+?)(?:\*\*|__)\s*(.*)$/.exec(item.raw);
	const split = /^([^:.!?]{2,40}?)(?::| [–—-]) +(.+)$/.exec(all);
	const [term, rest] = bold ? [named(bare(bold[1])), bare(bold[2])] : split ? [named(split[1].trim()), split[2]] : ['', ''];
	if (term && topic(term) && wordCount(term) <= 6) {
		return { cells: rest && rest.length <= FACT_LIMIT && !/^\(/.test(rest) ? [term, rest] : [term], ...state };
	}
	const whole = named(all);
	const first = named(bare(sentences(plain(item.raw))[0] ?? ''));
	const short = (most: number) => [whole, first].find((text) => /\p{L}{2}/u.test(text) && fits(text, most));
	const text = short(POINT_LINES) ?? (ordered ? short(SENTENCE_LINES) : undefined);
	return text ? { cells: [text], ...state } : undefined;
}

/** At most three; steps end before one that is missing, so that their numbers are the real ones. */
function kept(found: (Row | undefined)[], ordered: boolean): Row[] {
	const gap = ordered ? found.indexOf(undefined) : -1;
	const whole = (gap < 0 ? found : found.slice(0, gap)).filter((row): row is Row => !!row);
	return whole.slice(0, MOST_POINTS);
}

/** `total`: how many steps there are when the card has fewer of them. */
const steps = (rows: Row[], total: number): Points => ({ layout: 'steps', rows, ...(rows.length && total > rows.length ? { total } : {}) });

function numbered(blocks: Block[]): Points {
	const found = blocks.flatMap((block) => {
		const match = block.kind === 'heading' ? NUMBERED_HEADING.exec(plain(block.raw)) : null;
		return match?.[2] ? [match] : [];
	});
	if (found.length < 2) return steps([], 0);
	const whole = kept(
		found.map(([, label, text]) => {
			const words = topic(named(bare(text)));
			return words ? { cells: /^\d+$/.test(label) ? [words] : [label, words] } : undefined;
		}),
		true
	);
	return steps(whole, found.length);
}

function listed(blocks: Block[]): Points | undefined {
	const lists = blocks.filter((block) => block.kind === 'list' && block.items.length >= 2) as Extract<Block, { kind: 'list' }>[];
	const list = lists.find((entry) => entry.items.length >= 3) ?? lists[0];
	if (!list) return undefined;
	const found = kept(list.items.map((item) => pointOf(item, list.ordered)), list.ordered);
	// a fact beside one name only would make that name look more important
	const rows = found.every((row) => row.cells.length > 1) ? found : found.map((row) => ({ ...row, cells: row.cells.slice(0, 1) }));
	if (!rows.length) return undefined;
	return list.ordered ? steps(rows, list.items.length) : { layout: 'list', rows };
}

const asRows = (texts: (string | undefined)[], least: number): Row[] => {
	const rows = [...new Set(texts)].flatMap((text) => (text ? [{ cells: [text] }] : []));
	return rows.length < least ? [] : rows.slice(0, MOST_POINTS);
};

function headed(blocks: Block[]): Row[] {
	const headings = blocks.filter((block) => block.kind === 'heading');
	const deepest = Math.max(0, ...headings.map((block) => block.level));
	const sections = headings.filter((block) => block.level === deepest);
	return sections.length < 2 ? [] : asRows(sections.map((block) => topic(named(bare(block.raw)))), 2);
}

/** Names the answer sets in bold. Bold inside a sentence can also be mere stress ("not"), so a name starts large. */
function emphasised(raws: string[]): Row[] {
	const found = raws.flatMap((raw) => [...raw.matchAll(BOLD)].map((match) => named(bare(match[1]))));
	return asRows(found.map((text) => (/^[\p{Lu}\p{N}]/u.test(text) && !/[.!?]$/.test(text) && wordCount(text) <= 5 ? topic(text) : undefined)), 2);
}

/**
 * The sentence an answer opens with, when it is complete and needs none before it: that one is the
 * answer itself. A later one may be about something else than the title, so none takes its place.
 */
function said(raws: string[]): Row[] {
	const text = raws.map(plain).find((words) => contentSentences(words).length);
	const [opening] = text ? contentSentences(text) : [];
	if (!text || !opening) return [];
	// an opening like "Here is" belongs to the sentence; without it the rest is a part
	const full = sentences(text).some((sentence) => sentence.toLowerCase().endsWith(opening.toLowerCase()));
	const alone = /^["“„«¿]/.test(opening) || (/[.!]["”“»)]?$/.test(opening) && wordCount(opening) >= 3 && !REFERS.test(opening));
	return full && alone && fits(bare(opening), SENTENCE_LINES) ? asRows([bare(opening)], 1) : [];
}

/** The title an answer gives itself, whole; section headings are none. */
function titleOf(blocks: Block[]): string | undefined {
	const headings = blocks.filter((block) => block.kind === 'heading');
	const [first, ...others] = headings;
	if (!first || !others.length || others.some((block) => block.level <= first.level)) return undefined;
	const title = withoutOpening(bare(first.raw));
	return title && title.length <= TITLE_LIMIT && !GENERIC.test(title) && !NUMBERED_HEADING.test(title) ? title : undefined;
}

function points(markdown: string): Omit<DrawnPicture, 'tint'> {
	const blocks = readBlocks(withoutRestated(markdown));
	const raws = blocks.flatMap((block) => (block.kind === 'text' || block.kind === 'quote' ? [block.raw] : []));
	const sections = numbered(blocks);
	const list = sections.rows.length ? undefined : listed(blocks);
	const found: Points = sections.rows.length
		? sections
		: (list ?? { layout: 'list', rows: [headed(blocks), emphasised(raws), said(raws)].find((rows) => rows.length) ?? [] });
	const title = titleOf(blocks);
	return {
		layout: found.rows.length ? found.layout : 'text',
		titled: true,
		...(title ? { heading: title } : {}),
		...(found.rows.length ? { rows: found.rows } : {}),
		...(found.total ? { total: found.total } : {})
	};
}

/** Nothing but a title, or one point below it. */
export const saysLittle = (picture: Pick<DrawnPicture, 'titled' | 'rows'>): boolean => !!picture.titled && (picture.rows?.length ?? 0) < 2;

/**
 * The picture of a chat's answers, newest first: the newest one with a table, code, a figure or
 * several points, else the newest one with a point, else the title alone. Its title is the
 * chat's own unless the answer has one (`titled` without a heading). No answers: undefined.
 */
export function cardAnswer(answers: string[], tint: string): DrawnPicture | undefined {
	let little: DrawnPicture | undefined;
	for (const markdown of answers) {
		const drawn = answerPicture(markdown, tint);
		const own = ['table', 'code'].includes(drawn.layout) || (drawn.layout === 'number' && !isCut(drawn.heading ?? ''));
		const picture: DrawnPicture = own ? drawn : { ...points(markdown), tint };
		if (!saysLittle(picture)) return picture;
		if (!little || (!little.rows && picture.rows)) little = picture;
	}
	return little;
}
