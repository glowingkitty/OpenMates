/**
 * What an answer made itself: an app, a page, a document, an email, a table, code, a picture or a stitch pattern. This is
 * the one place for the order made, found, words: for the card on the timeline, the opened card and
 * the picture above an answer. The newest answer that has a result decides, and the order counts
 * inside that answer; so an app of an early answer never covers what a later one found.
 */
import type { OpenedEmbed } from '../card/result';
import type { DrawnPicture } from '../core/types';
import { sentences } from './answer/words';

/** Registry name of an app made of several files. */
export const APP = 'code-application';
const CODE = 'code-code';
/** Registry name of a pattern for an embroidery machine. */
export const STITCHES = 'design-embroidery';
const MADE: ReadonlySet<string> = new Set([APP, 'docs-doc', 'mail-email', 'sheets-sheet', CODE]);

export const isMade = ({ key, kind }: Pick<OpenedEmbed, 'key' | 'kind'>): boolean => MADE.has(key) || kind === 'image' || (key === STITCHES && kind === 'chart');

/** A table of the answer, and the pages and news it read for its words. */
const OF_THE_WORDS: ReadonlySet<string> = new Set(['sheets-sheet', 'web-website', 'news-article', 'app:web:search', 'app:web:read', 'app:web:browse', 'app:news:search']);

/** It only belongs to the words of an answer: a picture made for the whole answer goes before it. */
export const isOfTheWords = ({ key }: Pick<OpenedEmbed, 'key'>): boolean => OF_THE_WORDS.has(key);

/**
 * The results of one answer in the order in which they stand for it; each group keeps its own order.
 * Code beside an app is one of its files or the command that starts it, so the app goes before it.
 */
export function madeFirst<E extends Pick<OpenedEmbed, 'key' | 'kind'>>(embeds: E[]): E[] {
	const hasApp = embeds.some(({ key }) => key === APP);
	const rank = (embed: E): number => (!isMade(embed) ? 2 : hasApp && embed.key === CODE ? 1 : 0);
	return embeds.toSorted((a, b) => rank(a) - rank(b));
}

/** An app without a stored picture: its name and what the answer says about it, nothing invented. */
export function withWords<D extends Pick<DrawnPicture, 'layout' | 'rows'>>(drawing: D, words: string): D {
	const [said] = drawing.layout === 'app' ? sentences(words) : [];
	return said ? { ...drawing, rows: [{ cells: [said] }] } : drawing;
}
