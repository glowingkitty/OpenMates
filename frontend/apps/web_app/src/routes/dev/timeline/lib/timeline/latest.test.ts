import { describe, expect, it } from 'vitest';
import type { CardState, TimelineCard, TimelineSections } from '../core/types';
import { withLatest } from './latest';

const card = (id: string, time: number, state: CardState = 'done'): TimelineCard => ({
	id,
	source: 'chat',
	state,
	title: id,
	time
});
const sections = (past: TimelineSections['past'], now?: TimelineCard): TimelineSections => ({
	past,
	running: [],
	now,
	next: [],
	forYou: []
});
const monday = { dayKey: '2026-12-21', label: 'Monday', cards: [card('bread', 1), card('train', 2)] };
const today = { dayKey: '2026-12-24', label: 'Today', cards: [card('gift', 9)] };

describe('the large card under Now', () => {
	// contract-test: tooling
	it('is the chat used last when nothing runs, and that chat leaves its day', () => {
		const out = withLatest(sections([monday]));
		expect(out.now?.id).toBe('train');
		expect(out.past.map((d) => d.cards.map((c) => c.id))).toEqual([['bread']]);
	});
	// contract-test: tooling
	it('leaves no empty day behind', () => {
		const out = withLatest(sections([monday, today]));
		expect(out.now?.id).toBe('gift');
		expect(out.past.map((d) => d.dayKey)).toEqual(['2026-12-21']);
	});
	// contract-test: tooling
	it('stays the running chat, and stays empty without any chat', () => {
		const live = sections([today], card('flight', 5, 'running'));
		expect(withLatest(live)).toBe(live);
		expect(withLatest(sections([])).now).toBeUndefined();
	});
	// contract-test: tooling
	it('does not change the lists it was given', () => {
		withLatest(sections([monday]));
		expect(monday.cards).toHaveLength(2);
	});
});
