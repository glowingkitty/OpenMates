import { describe, expect, it, vi } from 'vitest';
import type { CardState, TimelineCard, TimelineSections } from '../core/types';

// The parts of other areas read stored data; here only the summary counts.
vi.mock('./parts', () => ({
	QuietSection: undefined,
	forYouError: () => null,
	nextError: () => null,
	summaryOf: (part: string) => (part === 'evening' ? 'evening' : null)
}));
const { closingOf } = await import('./closing');

const card = (id: string, state: CardState): TimelineCard => ({ id, source: 'chat', state, title: id, time: 1 });
const sections = (running: TimelineCard[], now?: TimelineCard): TimelineSections => ({ past: [], running, now, next: [], forYou: [] });
const labels = (...of: Parameters<typeof closingOf>) => closingOf(...of).map((heading) => heading.label);

describe('the headings below the past', () => {
	// contract-test: tooling
	it('have no Now while nothing runs, waits or has just finished', () => {
		expect(labels(sections([]), true, 'day')).toEqual([]);
		expect(labels(sections([], card('bread', 'done')), true, 'day')).toEqual(['Now']);
	});
	// contract-test: tooling
	it('have For you for the questions of a new account, on the page of all projects only', () => {
		const fresh = { ...sections([], card('moon', 'running')), starters: true };
		expect(labels(fresh, true, 'day')).toEqual(['Now', 'For you']);
		expect(labels(fresh, false, 'day')).toEqual(['Now']);
	});
	// contract-test: tooling
	it('say "Just finished" beside the summary until one of the cards runs', () => {
		expect(labels(sections([card('bread', 'done')]), true, 'evening')).toEqual(['Just finished', 'Now']);
		expect(labels(sections([card('gift', 'running'), card('bread', 'done')]), true, 'evening')).toEqual(['Running', 'Now']);
		expect(labels(sections([card('gift', 'needs_you'), card('bread', 'done')]), true, 'evening')).toEqual(['Running', 'Now']);
	});
});
