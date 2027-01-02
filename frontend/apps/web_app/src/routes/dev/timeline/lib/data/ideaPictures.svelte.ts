/**
 * Pictures for the server's general article ideas, which arrive without one: the article's own
 * picture from the summary route the app already uses when an article is opened. Asked once per
 * idea, only when its card comes near the screen (`wantIdeaPicture`, called by the card pictures'
 * `nearScreen`), and kept on this device. Without a picture the card keeps its symbol.
 */
import { get } from 'svelte/store';
import { getApiEndpoint } from '@repo/ui';
import { dailyInspirationStore, type DailyInspiration, type DailyInspirationSource } from '@openmates/ui/src/stores/dailyInspirationStore';
import { wikipediaNameMatches } from '@openmates/ui/src/utils/wikipediaLearning';
import type { TimelineCard } from '../core/types';
import { queued } from './chatContent';
import { articleKey, articleOf, readKnown, summaryPicture, type Article, type Known } from './ideaPictureCache';

const KEY = 'tl-idea-pictures';

class IdeaPictures {
	known = $state.raw<Known>(typeof localStorage === 'undefined' ? {} : readKnown(localStorage.getItem(KEY), Date.now()));
}
const pictures = new IdeaPictures();
/** Asked since the page was loaded; a failed one is not asked again before the next load. */
const asked = new Set<string>();

/** The article's own picture address, once it is known. */
export function ideaPicture(idea: DailyInspiration, source: DailyInspirationSource): string | undefined {
	const article = articleOf(idea, source);
	return (article && pictures.known[articleKey(article)]?.url) || undefined;
}

async function ask(article: Article): Promise<void> {
	const query = new URLSearchParams({ title: article.title, language: article.language });
	try {
		// Through the one queue of the cards near the screen.
		const res = await queued(() => fetch(getApiEndpoint(`/v1/wikipedia/summary?${query}`), { credentials: 'include' }));
		if (!res) return;
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		const url = summaryPicture(await res.json(), article.title, wikipediaNameMatches);
		pictures.known = { ...pictures.known, [articleKey(article)]: { url, at: Date.now() } };
		localStorage.setItem(KEY, JSON.stringify(pictures.known));
	} catch (error) {
		// The card keeps its symbol; a missing decoration is not a failure of the section.
		console.warn('[timeline for you] The picture of an article idea did not load', error);
	}
}

/** The card came near the screen: look its picture up if it is an article idea without one. */
export function wantIdeaPicture(card: TimelineCard): void {
	if (card.source !== 'suggestion' || card.picture?.url) return;
	const { inspirations, source } = get(dailyInspirationStore);
	const idea = inspirations.find((i) => i.inspiration_id === card.sourceId);
	const article = idea && articleOf(idea, source);
	if (!article) return;
	const key = articleKey(article);
	if (asked.has(key) || key in pictures.known) return;
	asked.add(key);
	void ask(article);
}
