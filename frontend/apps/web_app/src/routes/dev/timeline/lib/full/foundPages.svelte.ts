/**
 * The page of a web search (drawing l00): the words searched for, how many pages were found with
 * what, and every found page as a tile. The pages are read from the stored search, all at once, and
 * keep the order of the search. A page that cannot be read is left out, never made up.
 */
import { readFound } from '../chat/readFound';
import { foundOf, type StepFound } from '../chat/stepFound';
import { childIds, records, text, type Content } from '../pictures/results/fields';
import FoundGrid from './FoundGrid.svelte';
import type { ResultPage } from './resultPages';
import { S } from './strings';

const WEB = { app: 'web', skill: 'search' };

/** One place in the grid: not read yet, left out, or the page. */
type Place = StepFound | null | 'waits';

export class FoundPages {
	places = $state.raw<Place[]>([]);
	/** The chat the search was made in; the pages are found under it. */
	readonly chatId: string;
	#stop = new AbortController();

	constructor(content: Content, chatId: string, locale?: string) {
		this.chatId = chatId;
		const ids = childIds(content);
		if (!ids.length) {
			// Older searches keep their pages inside.
			this.places = records(content.results).map((c) => foundOf(WEB.app, WEB.skill, c, locale));
			return;
		}
		this.places = ids.map(() => 'waits');
		ids.forEach((id, n) => void this.#read(id, n, locale));
	}

	async #read(id: string, n: number, locale?: string): Promise<void> {
		let found: StepFound | null = null;
		try {
			found = await readFound(WEB, id, this.chatId, this.#stop.signal, locale);
		} catch (error) {
			if (!this.#stop.signal.aborted) console.error('[timeline/full] a found page could not be read', error);
		}
		if (!this.#stop.signal.aborted) this.places = this.places.map((p, i) => (i === n ? found : p));
	}

	/** Pages that are there or still being read. */
	get count(): number {
		return this.places.filter((p) => p !== null).length;
	}

	/** The first one that is read stands for the search where it is shown small. */
	get first(): StepFound | undefined {
		return this.places.find((p): p is StepFound => p !== null && p !== 'waits');
	}

	/** Ends what is still being read. */
	close(): void {
		this.#stop.abort();
	}
}

/** Null without words or pages: an unfinished, failed or empty search keeps the current app's view, which says so. */
export function searchPage(content: Content, chatId: string, locale?: string): ResultPage | null {
	const title = text(content, 'query');
	if (!title) return null;
	const found = new FoundPages(content, chatId, locale);
	if (!found.count) return null;
	const provider = text(content, 'provider');
	return {
		app: WEB.app,
		list: true,
		get picture() {
			return { ...(found.first ?? { look: 'thing', upright: false }), title, detail: '' } as ResultPage['picture'];
		},
		title,
		get source() {
			return S.pagesFound(found.count, provider);
		},
		facts: [],
		body: FoundGrid,
		content: { found },
		used: '',
		close: () => found.close()
	};
}
