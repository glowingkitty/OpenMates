/**
 * The page of a web or picture search (drawings l00 and l09): the words searched for, how much was
 * found with what, and everything found as a tile. It is read from the stored search, all at once,
 * and keeps the order of the search. What cannot be read is left out, never made up.
 */
import { readFound } from '../chat/readFound';
import { foundOf, type StepFound } from '../chat/stepFound';
import { text, type Content } from '../pictures/results/fields';
import FoundGrid from './FoundGrid.svelte';
import { FoundList } from './foundList.svelte';
import type { ResultPage } from './resultPages';
import { S } from './strings';

/** The searches with such a page, and how each counts what it found. */
const SEARCHES = {
	web: { app: 'web', skill: 'search', count: S.pagesFound },
	images: { app: 'images', skill: 'search', count: S.picturesFound }
} as const;
export type SearchKind = keyof typeof SEARCHES;

export class FoundPages extends FoundList<StepFound> {
	readonly kind: SearchKind;

	constructor(kind: SearchKind, content: Content, chatId: string, locale?: string) {
		const { app, skill } = SEARCHES[kind];
		super(content, chatId, (id, signal) => readFound({ app, skill }, id, chatId, signal, locale), (c) => foundOf(app, skill, c, locale));
		this.kind = kind;
	}
}

/** Null without words or pages: an unfinished, failed or empty search keeps the current app's view, which says so. */
export function searchPage(kind: SearchKind, content: Content, chatId: string, locale?: string): ResultPage | null {
	const title = text(content, 'query');
	if (!title) return null;
	const found = new FoundPages(kind, content, chatId, locale);
	if (!found.count) return null;
	const provider = text(content, 'provider');
	return {
		app: kind,
		list: true,
		get picture() {
			return { ...(found.first ?? { look: kind === 'images' ? 'picture' : 'thing', upright: false }), title, detail: '' } as ResultPage['picture'];
		},
		title,
		get source() {
			return SEARCHES[kind].count(found.count, provider);
		},
		facts: [],
		body: FoundGrid,
		content: { found },
		used: '',
		close: () => found.close()
	};
}
