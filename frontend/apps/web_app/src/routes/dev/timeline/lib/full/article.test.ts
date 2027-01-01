// contract-test-file: tooling
import { writable } from 'svelte/store';
import { beforeEach, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => {
	const state = <T>(value: T): T => value;
	vi.stubGlobal('$state', Object.assign(state, { raw: state }));
	return { signedIn: true, saved: null as string | null, save: vi.fn() };
});
vi.mock('@repo/ui', () => ({
	getApiEndpoint: (path: string) => `https://api.example.org${path}`,
	authStore: { subscribe: (run: (v: unknown) => void) => (run({ isAuthenticated: h.signedIn }), () => {}) },
	text: { subscribe: (run: (v: unknown) => void) => (run((key: string) => key), () => {}) }
}));
vi.mock('svelte-i18n', () => ({ locale: writable('de-DE') }));
vi.mock('@openmates/ui/src/services/wikipediaStudyInterest', () => ({
	findWikipediaStudyInterest: () => h.saved,
	saveWikipediaStudyInterest: h.save
}));
vi.mock('@openmates/ui/src/utils/wikipediaLearning', () => import('../../../../../../../../packages/ui/src/utils/wikipediaLearning'));
vi.mock('./ArticleText.svelte', () => ({ default: {} }));

import { Article, watchArticles } from './article.svelte';
import type { OpenView } from './mediaViews';

const LINK = { wikiTitle: 'Ada_Lovelace', displayText: 'Ada Lovelace', language: null };
const SUMMARY = { language: 'de', title: 'Ada Lovelace', description: 'Mathematikerin', extract: 'Sie schrieb ein Programm.', thumbnail_url: 'https://pictures.example.org/ada.jpg' };
const GUIDE = { language: 'de', canonical_title: 'Ada Lovelace', questions: ['Was hat sie geschrieben?'], related_articles: [] };
const asked = vi.fn();
let answers: Record<string, unknown>;
const fetched = vi.fn(async (url: string) => {
	const found = answers[new URL(url).pathname.split('/').at(-1) ?? ''];
	return found ? Response.json(found) : new Response('', { status: 503 });
});

beforeEach(() => {
	Object.assign(h, { signedIn: true, saved: null });
	h.save.mockReset().mockResolvedValue('memory');
	fetched.mockClear();
	asked.mockClear();
	answers = { summary: SUMMARY, learning: GUIDE };
	vi.stubGlobal('fetch', fetched);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

const open = async (link = {}, ask?: (words: string) => Promise<void>): Promise<Article> => {
	const article = new Article({ ...LINK, ...link }, { ask, asked, open: () => {} });
	await article.load();
	return article;
};

test('the page is what the app loads for the article, in the language of the app', async () => {
	const { page } = await open();
	expect(fetched.mock.calls[0][0]).toBe('https://api.example.org/v1/wikipedia/summary?title=Ada_Lovelace&language=de-DE');
	expect(page).toMatchObject({ app: 'study', title: 'Ada Lovelace', source: 'Mathematikerin', picture: { image: SUMMARY.thumbnail_url } });
	expect(page.go?.href).toBe('https://de.wikipedia.org/wiki/Ada_Lovelace');
});

test('an article with another name is not shown, and nothing leads to it', async () => {
	answers.summary = { ...SUMMARY, title: 'Ada (Programmiersprache)' };
	const article = await open({ thumbnailUrl: 'https://pictures.example.org/other.jpg' }, async () => {});
	expect(article.state).toBe('missing');
	expect(article.page.go).toBeUndefined();
	expect(article.page.picture.image).toBeUndefined();
	expect(article.mention).toBeUndefined();
	expect(fetched).toHaveBeenCalledTimes(1);
});

test('without an account the article is there, its questions are not asked for', async () => {
	h.signedIn = false;
	const article = await open();
	expect(article.state).toBe('ready');
	expect(fetched).toHaveBeenCalledTimes(1);
});

test('questions of another article are not offered, and can be tried again', async () => {
	answers.learning = { ...GUIDE, canonical_title: 'Charles Babbage' };
	const article = await open();
	expect(article.guide).toBeNull();
	expect(article.guideFailed).toBe(true);
	answers.learning = GUIDE;
	await article.loadGuide();
	expect(article.guide?.questions).toEqual(GUIDE.questions);
	expect(article.guideFailed).toBe(false);
});

test('a question names the article, goes out once and closes the page', async () => {
	let sent = (): void => {};
	const ask = vi.fn(() => new Promise<void>((resolve) => (sent = resolve)));
	const article = await open({}, ask);
	const first = article.ask('Was hat sie geschrieben?');
	await article.ask('Was hat sie geschrieben?');
	expect(asked).not.toHaveBeenCalled();
	sent();
	await first;
	expect(ask).toHaveBeenCalledExactlyOnceWith('@wikipedia:de:Ada_Lovelace Was hat sie geschrieben?');
	expect(asked).toHaveBeenCalledOnce();
});

test('a refused question keeps the page and says so', async () => {
	const article = await open({}, () => Promise.reject(new Error('refused')));
	await article.ask('Was hat sie geschrieben?');
	expect(article.failed).toBe('question');
	expect(article.busy).toBeNull();
	expect(asked).not.toHaveBeenCalled();
});

test('the interest is saved once and known the next time', async () => {
	const article = await open();
	expect(article.saved).toBe(false);
	await article.save();
	expect(article.saved).toBe(true);
	expect(h.save).toHaveBeenCalledExactlyOnceWith(article.identity);
	h.saved = 'memory';
	expect((await open()).saved).toBe(true);
});

test('a related article takes the place of the open one, whose loading ends', async () => {
	const views: OpenView[] = [];
	const target = new EventTarget();
	vi.stubGlobal('document', target);
	const stop = watchArticles((view) => views.push(view), () => undefined, asked);
	target.dispatchEvent(new CustomEvent('wikifullscreen', { detail: LINK }));
	const first = views[0].page?.content.article as Article;
	first.related({ title: 'Charles Babbage', canonical_title: 'Charles Babbage', language: 'de' });
	expect(views).toHaveLength(2);
	expect(views[1].page?.title).toBe('Charles Babbage');
	expect(views[1].page?.id).not.toBe(views[0].page?.id);
	expect((fetched.mock.calls[0] as unknown as [string, RequestInit])[1].signal?.aborted).toBe(true);
	stop();
	target.dispatchEvent(new CustomEvent('wikifullscreen', { detail: LINK }));
	expect(views).toHaveLength(2);
});
