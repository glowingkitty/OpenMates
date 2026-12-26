/**
 * cardAnswer: what a chat's answers look like on its card. A table, code or a figure is drawn as
 * it is. Any other answer is at most three points that make sense alone (whole list items, headings
 * or names set in bold). Neither the chat's title nor a title the answer gives itself stands there
 * (owner, 25 Dec). An answer without points has no picture; its first sentence that says something
 * is shown as a message of OpenMates (layout `answer`), and only where no picture is coming. An
 * answer that says nothing has not even that, and its card keeps showing the question.
 */
import type { DrawnPicture } from '../../core/types';
import { lines } from '../fit';
import { answerPicture, NUMBERED_HEADING } from './answerPicture';
import { plain, readBlocks, type Block, type ListItem } from './blocks';
import { isCut, isHollow, sentences, shorten, statements, withoutLoneQuote, withoutRestated, wordCount } from './words';

type Row = NonNullable<DrawnPicture['rows']>[number];
type Points = Pick<DrawnPicture, 'layout' | 'total'> & { rows: Row[] };

export const MOST_POINTS = 3;
/** More letters than a bubble has room for; it ends itself where its room ends. */
const SENTENCE_LIMIT = 240;
/** A fact this short stands beside its term ("open until 22:00"). */
const FACT_LIMIT = 18;
/** Lines of a small card a point may take, and a step, which may be longer. */
const POINT_LINES = 2;
const SENTENCE_LINES = 3;
/** Letter size and width of a point on a small card (cqi), as in DrawnPic. */
const LETTERS = 6.67;
const WIDTH = 68;

const BOLD = /(?:\*\*|__)(?=\S)(.+?)(?:\*\*|__)/g;
/** Opens a part of a sentence, never a name or a topic. */
const DANGLING =
	/^(?:about|after|although|and|as|at|because|before|but|by|for|from|if|in|of|on|or|since|so|then|though|to|when|while|with|without|aber|als|am|an|auf|aus|bei|beim|bevor|da|dann|falls|für|im|in|mit|nach|nachdem|ob|oder|ohne|sobald|und|von|vor|weil|wenn|während|zu|zum|zur|a|con|cuando|de|desde|en|para|pero|por|si|sin|y|avec|dans|depuis|pour|quand|sans|sur)(?![\p{L}\p{N}])/iu;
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

/** The first sentence of the answer that says something, else that of the first item of its list. */
function sentenceOf(blocks: Block[]): string | undefined {
	const raws = blocks.flatMap((block) =>
		block.kind === 'text' || block.kind === 'quote' ? [block.raw] : block.kind === 'list' ? block.items.slice(0, 1).map((item) => item.raw) : []
	);
	for (const raw of raws) {
		const [first] = statements(plain(raw).replace(/\s+/g, ' '));
		const text = first && bare(first);
		if (text) return shorten(text, SENTENCE_LIMIT);
	}
	return undefined;
}

/** `titled`: its points stand in full or not at all, without a heading above them. */
function points(markdown: string): Omit<DrawnPicture, 'tint'> | undefined {
	const blocks = readBlocks(withoutRestated(markdown));
	const raws = blocks.flatMap((block) => (block.kind === 'text' || block.kind === 'quote' ? [block.raw] : []));
	const sections = numbered(blocks);
	const list = sections.rows.length ? undefined : listed(blocks);
	const found: Points = sections.rows.length
		? sections
		: (list ?? { layout: 'list', rows: [headed(blocks), emphasised(raws)].find((rows) => rows.length) ?? [] });
	// one point alone is a part of the answer, not the answer
	if (found.rows.length > 1 || found.total) return { ...found, titled: true };
	const sentence = sentenceOf(blocks);
	if (sentence) return { layout: 'answer', heading: sentence };
	return found.rows.length ? { ...found, titled: true } : undefined;
}

/** The beginning of the answer, or one point. */
export const saysLittle = (picture: Pick<DrawnPicture, 'layout' | 'titled' | 'rows'>): boolean =>
	picture.layout === 'answer' || (!!picture.titled && (picture.rows?.length ?? 0) < 2);

/**
 * The picture of a chat's answers, newest first: the newest one with a table, code, a figure or
 * several points, else the sentence of the newest one that says something. Undefined when none does.
 */
export function cardAnswer(answers: string[], tint: string): DrawnPicture | undefined {
	let little: DrawnPicture | undefined;
	for (const markdown of answers) {
		const drawn = answerPicture(markdown, tint);
		// the heading above a table or code names the topic
		if (['table', 'code'].includes(drawn.layout)) return { ...drawn, heading: undefined };
		if (drawn.layout === 'number' && !isCut(drawn.heading ?? '')) return drawn;
		const found = points(markdown);
		if (!found) continue;
		const picture = { ...found, tint };
		if (!saysLittle(picture)) return picture;
		little ??= picture;
	}
	return little;
}
