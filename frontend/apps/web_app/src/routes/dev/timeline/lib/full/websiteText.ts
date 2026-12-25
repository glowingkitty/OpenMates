/**
 * The words of a found web page as they are stored with the result: its description, then the
 * passages the search returned. Older results can hold HTML tags; only the words are shown.
 */
import type { Content } from '../pictures/results/fields';

export interface Piece {
	text: string;
	/** The part the answer refers to. */
	used: boolean;
}

/** The words of a piece of HTML. A document made this way runs no scripts and loads nothing. */
const plain = (value: string): string =>
	(new DOMParser().parseFromString(value, 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim();

export function paragraphsOf(content: Content): string[] {
	const passages = content.extra_snippets;
	const list: unknown[] = Array.isArray(passages) ? passages : typeof passages === 'string' ? passages.split('|') : [];
	const all = [content.description, ...list].filter((v): v is string => typeof v === 'string').map(plain);
	return [...new Set(all.filter(Boolean))];
}

/** Cuts a paragraph at the used words, however they are spaced or capitalised. */
export function cutAt(paragraph: string, used: string): Piece[] {
	const words = used.trim().split(/\s+/).filter(Boolean);
	const found = words.length
		? new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'i').exec(paragraph)
		: null;
	if (!found) return [{ text: paragraph, used: false }];
	const end = found.index + found[0].length;
	return [
		{ text: paragraph.slice(0, found.index), used: false },
		{ text: found[0], used: true },
		{ text: paragraph.slice(end), used: false }
	].filter((piece) => piece.text);
}
