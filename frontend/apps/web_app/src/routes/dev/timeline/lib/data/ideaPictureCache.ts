/**
 * What is known about the pictures of the server's general article ideas. Pure functions; asking
 * the server is in `ideaPictures.svelte.ts`. "No picture" is an answer too and is kept.
 */
import type { DailyInspiration, DailyInspirationSource } from '@openmates/ui/src/stores/dailyInspirationStore';

export interface Article {
	title: string;
	language: string;
}
export type Known = Record<string, { url: string | null; at: number }>;

/** An answer is asked again after this long. */
export const KEEP_MS = 7 * 86_400_000;

export const articleKey = (a: Article): string => `${a.language}:${a.title}`;

/**
 * The article whose picture may be looked up. Only for ideas everybody gets: they say nothing
 * about the account, and a personal idea was already looked up by the server.
 */
export function articleOf(idea: DailyInspiration, source: DailyInspirationSource): Article | null {
	if (source !== 'public-daily' || idea.content_type !== 'wiki' || !idea.wiki || idea.wiki.thumbnail_url) return null;
	const title = idea.wiki.wiki_title || idea.wiki.title;
	return title ? { title, language: idea.wiki.source_language || idea.language || 'en' } : null;
}

/** The picture in the server's answer; null when it has none or tells of another article. */
export function summaryPicture(data: unknown, title: string, sameName: (a: string, b: string) => boolean): string | null {
	const d = (data ?? {}) as { title?: unknown; canonical_title?: unknown; thumbnail_url?: unknown };
	const name = d.title || d.canonical_title;
	if (typeof name !== 'string' || !sameName(title.replaceAll('_', ' '), name)) return null;
	return typeof d.thumbnail_url === 'string' && d.thumbnail_url.startsWith('https://') ? d.thumbnail_url : null;
}

/** Reads the stored text; whatever is damaged or too old is left out. */
export function readKnown(text: string | null, now: number): Known {
	let stored: unknown;
	try {
		stored = JSON.parse(text ?? '{}');
	} catch (error) {
		console.warn('[timeline for you] The kept picture addresses are damaged and are asked again', error);
		return {};
	}
	if (typeof stored !== 'object' || stored === null) return {};
	return Object.fromEntries(
		Object.entries(stored as Known).filter(
			([, v]) => (v?.url === null || typeof v?.url === 'string') && typeof v.at === 'number' && now - v.at < KEEP_MS
		)
	);
}
