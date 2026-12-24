// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import type { CardState, TimelineCard, TimelineSections } from '../core/types';
import { keepPlaces } from './keepPlaces';

const card = (id: string, time: number, state: CardState = 'done'): TimelineCard => ({ id, source: 'chat', state, title: id, time });
const sections = (past: TimelineSections['past'], running: TimelineCard[] = [], now?: TimelineCard): TimelineSections => ({
	past,
	running,
	now,
	next: [],
	forYou: []
});
const monday = { dayKey: '2026-12-21', label: 'Monday', cards: [card('bread', 1), card('train', 2), card('soup', 3)] };
const today = { dayKey: '2026-12-24', label: 'Today', cards: [card('gift', 9)] };
const ids = (s: TimelineSections): string[][] => s.past.map((d) => d.cards.map((c) => c.id));

describe('cards someone reads further up', () => {
	// contract-test: tooling
	it('keep their place when one of them starts running, and it is not shown twice', () => {
		const next = sections([{ ...monday, cards: [monday.cards[1], monday.cards[2]] }, today], [], card('bread', 20, 'running'));
		const out = keepPlaces(next, [monday, today]);
		expect(ids(out)).toEqual([['bread', 'train', 'soup'], ['gift']]);
		expect(out.past[0].cards[0]).toMatchObject({ state: 'running', time: 1 });
		expect(out.now).toBeUndefined();
	});
	// contract-test: tooling
	it('keep their place when one of them is answered and belongs to today', () => {
		const next = sections([{ ...monday, cards: [monday.cards[0], monday.cards[2]] }, { ...today, cards: [today.cards[0], card('train', 20)] }]);
		expect(ids(keepPlaces(next, [monday, today]))).toEqual([['bread', 'train', 'soup'], ['gift']]);
	});
	// contract-test: tooling
	it('keep their place when one of them is answered again on its own day', () => {
		const day = { ...today, cards: [card('gift', 9), card('lamp', 10)] };
		const next = sections([{ ...today, cards: [card('lamp', 10), card('gift', 20)] }]);
		const out = keepPlaces(next, [day]);
		expect(ids(out)).toEqual([['gift', 'lamp']]);
		expect(out.past[0].cards[0].time).toBe(9);
	});
	// contract-test: tooling
	it('keep a day whose only card left it', () => {
		const only = { ...monday, cards: [monday.cards[0]] };
		expect(ids(keepPlaces(sections([today], [card('bread', 20, 'running')]), [only, today]))).toEqual([['bread'], ['gift']]);
	});
	// contract-test: tooling
	it('let new and older chats in, and deleted chats go', () => {
		const older = { dayKey: '2026-12-20', label: 'Sunday', cards: [card('walk', 0)] };
		const next = sections([older, { ...monday, cards: [monday.cards[0], monday.cards[2]] }, { ...today, cards: [today.cards[0], card('new', 20)] }]);
		expect(keepPlaces(next, [monday, today])).toBe(next);
		expect(ids(next)).toEqual([['walk'], ['bread', 'soup'], ['gift', 'new']]);
	});
});
