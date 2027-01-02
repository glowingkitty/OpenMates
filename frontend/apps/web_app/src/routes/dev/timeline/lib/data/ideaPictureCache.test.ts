/** Unit tests of the article pictures: which ideas may ask, and what counts as a picture. */
import { describe, expect, it, vi } from 'vitest';
import type { DailyInspiration } from '@openmates/ui/src/stores/dailyInspirationStore';
import { articleKey, articleOf, KEEP_MS, readKnown, summaryPicture } from './ideaPictureCache';

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const idea = (thumbnail: string | null = null, content = 'wiki'): DailyInspiration => ({
	inspiration_id: 'i1', phrase: 'Are we alone?', category: 'science', content_type: content, video: null, generated_at: 1, language: 'de',
	wiki: { title: 'Fermi-Paradoxon', wiki_title: 'Fermi_paradox', source_language: 'en', description: null, thumbnail_url: thumbnail, wikidata_id: null, extract: null }
});

describe('ideaPictureCache', () => {
	// contract-test: tooling
	it('asks for the source article of a general idea without a picture', () => {
		const article = articleOf(idea(), 'public-daily');
		expect(article).toEqual({ title: 'Fermi_paradox', language: 'en' });
		expect(articleKey(article!)).toBe('en:Fermi_paradox');
	});
	// contract-test: tooling
	it('never asks for personal ideas, stand-ins, videos or ideas with a picture', () => {
		expect(articleOf(idea(), 'personalized')).toBeNull();
		expect(articleOf(idea(), 'authenticated-fallback')).toBeNull();
		expect(articleOf(idea(null, 'video'), 'public-daily')).toBeNull();
		expect(articleOf(idea('https://example.org/a.jpg'), 'public-daily')).toBeNull();
	});
	// contract-test: tooling
	it('takes the picture of the same article only', () => {
		const thumbnail_url = 'https://example.org/f.jpg';
		expect(summaryPicture({ title: 'Fermi paradox', thumbnail_url }, 'Fermi_paradox', same)).toBe(thumbnail_url);
		expect(summaryPicture({ canonical_title: 'Fermi paradox', thumbnail_url }, 'Fermi_paradox', same)).toBe(thumbnail_url);
		expect(summaryPicture({ title: 'Enrico Fermi', thumbnail_url }, 'Fermi_paradox', same)).toBeNull();
		expect(summaryPicture({ title: 'Fermi paradox', thumbnail_url: null }, 'Fermi_paradox', same)).toBeNull();
		expect(summaryPicture({ title: 'Fermi paradox', thumbnail_url: 'javascript:1' }, 'Fermi_paradox', same)).toBeNull();
		expect(summaryPicture(null, 'Fermi_paradox', same)).toBeNull();
	});
	// contract-test: tooling
	it('keeps answers for a week, "no picture" included, and drops damaged ones', () => {
		const now = 10 * KEEP_MS;
		const fresh = { a: { url: 'https://example.org/a.jpg', at: now - 1 }, b: { url: null, at: now - 1 } };
		expect(readKnown(JSON.stringify({ ...fresh, old: { url: null, at: now - KEEP_MS }, bad: { url: 5, at: now }, nil: null }), now)).toEqual(fresh);
		expect(readKnown(null, now)).toEqual({});
		expect(readKnown('null', now)).toEqual({});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		expect(readKnown('{', now)).toEqual({});
		expect(warn).toHaveBeenCalledOnce();
		warn.mockRestore();
	});
});
