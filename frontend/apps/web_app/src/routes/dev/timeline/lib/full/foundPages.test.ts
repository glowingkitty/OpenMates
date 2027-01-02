// contract-test-file: tooling
/** The page of a web search: its pages in the order of the search, and only pages that can be read. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StepFound } from '../chat/stepFound';
import type { FoundPages } from './foundPages.svelte';

const h = vi.hoisted(() => ({ waiting: new Map<string, (found: unknown) => void>(), stopped: [] as AbortSignal[] }));
vi.stubGlobal('$state', Object.assign(<T>(value: T): T => value, { raw: <T>(value: T): T => value }));
vi.mock('../chat/readFound', () => ({
	readFound: (_call: unknown, id: string, _chat: string, signal: AbortSignal) => {
		h.stopped.push(signal);
		return new Promise((done) => h.waiting.set(id, done));
	}
}));
vi.mock('../pictures/foundImage', () => ({ foundImage: () => undefined }));
vi.mock('./FoundGrid.svelte', () => ({ default: {} }));

const { searchPage } = await import('./foundPages.svelte');

const found = (title: string): StepFound => ({ embedId: title, type: 'website', look: 'thing', title, detail: 'example.org', upright: false });
const answer = async (id: string, value: StepFound | null): Promise<void> => {
	h.waiting.get(id)?.(value);
	await Promise.resolve();
	await Promise.resolve();
};
const search = { query: 'night trains', provider: 'Brave Search', embed_ids: ['a', 'b', 'c'] };

describe('searchPage', () => {
	beforeEach(() => {
		h.waiting.clear();
		h.stopped.length = 0;
	});

	it('names the words, how many pages and what found them', () => {
		expect(searchPage('web', search, 'chat')).toMatchObject({ list: true, app: 'web', title: 'night trains', source: '3 pages, found with Brave Search' });
		expect(searchPage('web', { query: 'x', embed_ids: 'a' }, 'chat')?.source).toBe('1 page');
	});
	it('counts pictures as pictures', () => {
		expect(searchPage('images', search, 'chat')).toMatchObject({ list: true, app: 'images', source: '3 pictures, found with Brave Search' });
		expect(searchPage('images', { query: 'x', embed_ids: 'a' }, 'chat')?.source).toBe('1 picture');
	});
	it('leaves an unfinished or empty search to the view that says so', () => {
		expect(searchPage('web', { query: 'x' }, 'chat')).toBeNull();
		expect(searchPage('web', { query: 'x', results: [] }, 'chat')).toBeNull();
		expect(searchPage('web', { embed_ids: ['a'] }, 'chat')).toBeNull();
	});
	it('keeps the order of the search and leaves out a page that cannot be read', async () => {
		const page = searchPage('web', search, 'chat');
		const pages = page?.content.found as FoundPages;
		await answer('c', found('Third'));
		expect(pages.places.map((p) => (p === 'waits' ? p : p?.title))).toEqual(['waits', 'waits', 'Third']);
		await answer('a', found('First'));
		await answer('b', null);
		expect(pages.places.map((p) => (p === 'waits' ? p : p?.title))).toEqual(['First', undefined, 'Third']);
		expect(page?.source).toBe('2 pages, found with Brave Search');
		expect(page?.picture.title).toBe('night trains');
	});
	it('reads pages that an older search keeps inside', () => {
		const page = searchPage('web', { query: 'x', results: [{ title: 'Old page', url: 'https://example.org/old' }] }, 'chat');
		const pages = page?.content.found as FoundPages;
		expect(pages.places).toEqual([expect.objectContaining({ title: 'Old page', detail: 'example.org' })]);
		expect(h.waiting.size).toBe(0);
	});
	it('ends the reading when the page is left', async () => {
		const page = searchPage('web', search, 'chat');
		const pages = page?.content.found as FoundPages;
		page?.close?.();
		expect(h.stopped.every((signal) => signal.aborted)).toBe(true);
		await answer('a', found('Late'));
		expect(pages.places[0]).toBe('waits');
	});
});
