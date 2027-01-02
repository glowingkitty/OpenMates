/** Unit tests of the "For you" cards: only real, unopened ideas, and nothing invented. */
import { describe, expect, it } from 'vitest';
import type { DailyInspiration, DailyInspirationState } from '@openmates/ui/src/stores/dailyInspirationStore';
import { forYouCards as build, hasRealIdeas, refusedIdeas } from './forYouCards';

const forYouCards = (from: DailyInspirationState, found?: string) => build(from, (url) => `safe:${url}`, () => found);

const idea = (over: Partial<DailyInspiration> = {}): DailyInspiration => ({
	inspiration_id: 'i1', phrase: 'Why do leaves turn yellow?', title: 'Yellow leaves', category: 'science',
	content_type: 'wiki', video: null, generated_at: 1_700_000_000, assistant_response: 'A short explanation.',
	wiki: { title: 'Leaf', wiki_title: 'Leaf', description: null, thumbnail_url: 'https://example.org/leaf.jpg', wikidata_id: null, extract: null },
	...over
});
const state = (inspirations: DailyInspiration[], source: DailyInspirationState['source'] = 'personalized'): DailyInspirationState => ({
	inspirations, source, currentIndex: 0, phase1Empty: false, isPersonalized: source === 'personalized'
});

describe('forYouCards', () => {
	// contract-test: tooling
	it('shows an idea with its question and picture', () => {
		const [card] = forYouCards(state([idea()]));
		expect(card).toMatchObject({
			source: 'suggestion', state: 'for_you', forYouKind: 'idea', title: 'Yellow leaves', sourceId: 'i1',
			question: { heading: 'Why do leaves turn yellow?', text: 'A short explanation.', choices: [{ id: 'show', label: 'Show me' }] }
		});
		expect(card.picture).toEqual({ kind: 'image', url: 'safe:https://example.org/leaf.jpg' });
	});
	// contract-test: tooling
	it('shows the still of a video idea', () => {
		const video = { youtube_id: 'v1', title: 'Leaves', thumbnail_url: 'https://example.org/v.jpg', channel_name: null, view_count: null, duration_seconds: null, published_at: null };
		const [card] = forYouCards(state([idea({ content_type: 'video', video, wiki: null })], 'public-daily'));
		expect(card.picture).toEqual({ kind: 'video', url: 'safe:https://example.org/v.jpg' });
	});
	// contract-test: tooling
	it('uses the picture found for the article only when the idea has none', () => {
		const found = 'https://example.org/found.jpg';
		const bare = idea({ wiki: { ...idea().wiki!, thumbnail_url: null } });
		expect(forYouCards(state([bare]), found)[0].picture).toEqual({ kind: 'image', url: `safe:${found}` });
		expect(forYouCards(state([idea()]), found)[0].picture?.url).toBe('safe:https://example.org/leaf.jpg');
	});
	// contract-test: tooling
	it('draws the question when the idea has no picture', () => {
		expect(forYouCards(state([idea({ wiki: null })]))[0].picture?.drawn).toMatchObject({ layout: 'question', heading: expect.any(String) });
	});
	// contract-test: tooling
	it('leaves out stand-ins, guest cards, feature tips and opened ideas', () => {
		expect(forYouCards(state([idea()], 'authenticated-fallback'))).toEqual([]);
		expect(forYouCards(state([idea()], 'guest-onboarding'))).toEqual([]);
		expect(forYouCards(state([idea({ content_type: 'feature' }), idea({ is_opened: true }), idea({ surface: 'tasks' })]))).toEqual([]);
	});
});

describe('ideas that do not arrive', () => {
	// contract-test: tooling
	it('tells real ideas from stand-ins', () => {
		expect(hasRealIdeas(state([idea()]))).toBe(true);
		expect(hasRealIdeas(state([idea()], 'public-daily'))).toBe(true);
		for (const source of ['none', 'guest-onboarding', 'authenticated-fallback'] as const) expect(hasRealIdeas(state([idea()], source))).toBe(false);
	});
	// contract-test: tooling
	it('names ideas in another language, and stays quiet about an empty list', () => {
		expect(refusedIdeas([idea({ language: 'en' })], 'de')).toBe('the server sent them in another language');
		expect(refusedIdeas([idea({ language: 'de' })], 'de-AT')).toBeNull();
		expect(refusedIdeas([idea({ language: 'en', content_type: 'feature' })], 'de')).toBeNull();
		expect(refusedIdeas([], 'de')).toBeNull();
	});
});
