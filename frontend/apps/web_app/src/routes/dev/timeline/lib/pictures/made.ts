/**
 * What an answer made itself: an app, a page, a document, an email, a table, code or a picture. This is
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
const MADE: ReadonlySet<string> = new Set([APP, 'docs-doc', 'mail-email', 'sheets-sheet', CODE]);

export const isMade = ({ key, kind }: Pick<OpenedEmbed, 'key' | 'kind'>): boolean => MADE.has(key) || kind === 'image';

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
