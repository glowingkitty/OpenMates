/**
 * ownDrawing: the picture this device draws of an answer by itself, without asking anyone: a table
 * or code as it is, one big number, steps to follow, a yes or no. Undefined when the answer holds
 * none of them. A list of names or topics is no picture (owner's rule for cards, 26 Dec: never a
 * list on paper), also when it is numbered. Nothing here is ever cut: what does not fit is not drawn.
 */
import type { DrawnPicture } from '../../core/types';
import { lines } from '../fit';
import type { YesNoInfo } from '../info/templates/yesno';
import { answerPicture, NUMBERED_HEADING } from './answerPicture';
import { plain, readBlocks, type Block, type ListItem } from './blocks';
import { isCut, sentences, statements, withoutLoneQuote, withoutRestated, wordCount } from './words';

type Drawing = Omit<DrawnPicture, 'tint'>;
type Row = NonNullable<DrawnPicture['rows']>[number];

const MOST_STEPS = 3;
/** Lines a step may take on a small card, its letter size and its width there (cqi), as in DrawnPic. */
const STEP_LINES = 3;
const LETTERS = 6.67;
const WIDTH = 68;
/** Fewer words than this name a thing ("Lemon balm") and tell nobody what to do. */
const TELLING = 3;
/** The template's own limit; a longer reason would be cut, and a "yes" without its "but" is wrong. */
const REASON_LIMIT = 48;
const YES_NO = /^(yes|no|ja|nein)\s*[,.:;!–—-]\s*(.*)$/iu;

export const bare = (text: string): string => withoutLoneQuote(plain(text).replace(/[\s.:;,–—-]+$/, '').replace(/^[\s:;,–—-]+/, ''));
const capital = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);
const fits = (text: string): boolean => /\p{L}{2}/u.test(text) && lines(text, LETTERS, WIDTH) <= STEP_LINES;
const wordsIn = (text: string): number => text.replace(/\([^()]*\)/g, '').split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

/** One step: what it is called when that says what to do, all of it, or its first sentence. */
function stepOf(item: ListItem): { name: string; row?: Row } {
	const bold = /^\s*(?:\*\*|__)(.+?)(?:\*\*|__)/.exec(item.raw);
	const all = bare(item.raw);
	const name = bold ? bare(bold[1]) : all;
	const text = [...(bold && wordCount(name) >= TELLING ? [name] : []), all, bare(sentences(plain(item.raw))[0] ?? '')].find(fits);
	return { name, ...(text ? { row: { cells: [text], ...(item.done === undefined ? {} : { done: item.done }) } } : {}) };
}

function headingSteps(blocks: Block[]): { name: string; labelled?: boolean; row?: Row }[] {
	return blocks.flatMap((block) => {
		const [, label, words] = (block.kind === 'heading' && NUMBERED_HEADING.exec(plain(block.raw))) || [];
		if (!words) return [];
		const name = bare(words);
		const labelled = !/^\d+$/.test(label);
		return [{ name, labelled, ...(fits(name) ? { row: { cells: labelled ? [label, name] : [name] } } : {}) }];
	});
}

/** Steps end before one that does not fit, so that their numbers are the real ones; one alone is not the way. */
function stepsOf(blocks: Block[]): Drawing | undefined {
	const headed = headingSteps(blocks);
	const lists = blocks.filter((block) => block.kind === 'list' && block.ordered && block.items.length >= 2) as Extract<Block, { kind: 'list' }>[];
	const list = lists.find(({ items }) => items.length >= 3) ?? lists[0];
	const found = headed.length >= 2 ? headed : (list?.items.map(stepOf) ?? []);
	const telling = found.filter((step) => ('labelled' in step && step.labelled) || wordsIn(step.name) >= TELLING);
	if (telling.length * 2 <= found.length) return undefined;
	const end = found.findIndex(({ row }) => !row);
	const rows = found.slice(0, end < 0 ? MOST_STEPS : Math.min(end, MOST_STEPS)).flatMap(({ row }) => row ?? []);
	if (rows.length < 2) return undefined;
	return { layout: 'steps', rows, titled: true, ...(found.length > rows.length ? { total: found.length } : {}) };
}

/** An answer that opens with a yes or no, when all of its first sentence has room below the big word. */
function yesNoOf(blocks: Block[]): Drawing | undefined {
	const [first] = blocks;
	if (first?.kind !== 'text') return undefined;
	const [opening, next] = statements(plain(first.raw).replace(/\s+/g, ' '));
	const [, word, rest] = YES_NO.exec(opening ?? '') ?? [];
	if (!word) return undefined;
	const reason = capital(bare(rest || (next ?? '')));
	if (!reason || reason.length > REASON_LIMIT) return undefined;
	const info: YesNoInfo = { template: 'yesno', answer: capital(word.toLocaleLowerCase()), reason };
	return { layout: 'results', info };
}

export function ownDrawing(markdown: string, tint: string): DrawnPicture | undefined {
	const drawn = answerPicture(markdown, tint);
	// the heading above a table or code names the topic
	if (['table', 'code'].includes(drawn.layout)) return { ...drawn, heading: undefined };
	const blocks = readBlocks(withoutRestated(markdown));
	const yesNo = yesNoOf(blocks);
	if (yesNo) return { ...yesNo, tint };
	if (drawn.layout === 'number' && !isCut(drawn.heading ?? '')) return drawn;
	const steps = stepsOf(blocks);
	return steps && { ...steps, tint };
}
