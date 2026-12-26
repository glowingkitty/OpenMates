/**
 * cardAnswer: what a chat's answers look like on its card when no picture was made for them. A table
 * and code are drawn as they are. Any other answer is a message of OpenMates with its beginning
 * (layout `answer`), never a list on paper (owner's rule for cards, 25 and 26 Dec): its first
 * sentence that says something. The title an answer gives itself does not stand there.
 */
import type { DrawnPicture } from '../../core/types';
import { answerPicture } from './answerPicture';
import { plain, readBlocks, type ListItem } from './blocks';
import { sentences, shorten, statements, withoutLoneQuote, withoutRestated } from './words';

/** More letters than a bubble has room for; it ends itself where its room ends. */
const SENTENCE_LIMIT = 240;
/** Items of a list up to this length stand one behind the other. */
const ITEM_LIMIT = 40;

const bare = (text: string): string => withoutLoneQuote(plain(text).replace(/[\s.:;,–—-]+$/, '').replace(/^[\s:;,–—-]+/, ''));

/** The items of a list as one sentence when all are short, else the first one. */
function listed(items: ListItem[]): string {
	const texts = items.map((item) => bare(item.raw)).filter(Boolean);
	return texts.every((text) => text.length <= ITEM_LIMIT) ? texts.join(', ') : (texts[0] ?? '');
}

/** The parts of an answer that are said, headings aside; what leads into a list has the list behind it. */
function said(markdown: string): { text: string; lead?: string }[] {
	const blocks = readBlocks(markdown);
	return blocks.flatMap((block, i) => {
		if (block.kind === 'list') return [{ text: listed(block.items) }];
		if (block.kind !== 'text' && block.kind !== 'quote') return [];
		const next = blocks[i + 1];
		const last = sentences(plain(block.raw)).at(-1)?.trim() ?? '';
		return [{ text: block.raw, ...(next?.kind === 'list' && last.endsWith(':') ? { lead: `${last} ${listed(next.items)}` } : {}) }];
	});
}

const bubble = (text: string, tint: string): DrawnPicture => ({ layout: 'answer', heading: shorten(text, SENTENCE_LIMIT), tint });

/** One answer; undefined when it says nothing, such as "You are welcome". */
export function saidBy(markdown: string, tint: string): DrawnPicture | undefined {
	const drawn = answerPicture(markdown, tint);
	// the heading above a table or code names the topic
	if (['table', 'code'].includes(drawn.layout)) return { ...drawn, heading: undefined };
	for (const part of said(withoutRestated(markdown))) {
		const [first] = statements(plain(part.text).replace(/\s+/g, ' '));
		const text = first ? bare(first) : part.lead;
		if (text) return bubble(text, tint);
	}
	return undefined;
}

/** The newest answer that says something, of answers that come newest first; else the first words of the newest one. */
export function cardAnswer(answers: string[], tint: string): DrawnPicture | undefined {
	for (const markdown of answers) {
		const picture = saidBy(markdown, tint);
		if (picture) return picture;
	}
	for (const markdown of answers) {
		const text = said(markdown).map(({ text }) => bare(text)).find(Boolean) ?? bare(markdown);
		if (text) return bubble(text, tint);
	}
	return undefined;
}
