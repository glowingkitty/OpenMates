// contract-test-file: tooling
/** Which night and day the summaries cover, at every part of the day and over a clock change. */
import { describe, expect, it } from 'vitest';
import type { TimelineCard } from '../core/types';
import { daySpan, dueToday, finishedIn, nightSpan } from './myDaysTime';

const quiet = { start: '22:30', end: '7:30' };
const at = (day: number, hours: number, minutes = 0): Date => new Date(2026, 11, day, hours, minutes);
const span = (from: Date, to: Date) => ({ from: from.getTime(), to: to.getTime() });

describe('the night and the day of the summaries', () => {
	// contract-test: tooling
	it('in the morning the night is the last one', () => {
		expect(nightSpan(quiet, at(24, 8))).toEqual(span(at(23, 22, 30), at(24, 7, 30)));
	});
	// contract-test: tooling
	it('in the evening the day is today', () => {
		expect(daySpan(quiet, at(24, 21))).toEqual(span(at(24, 7, 30), at(24, 22, 30)));
	});
	// contract-test: tooling
	it('after midnight the day is still the one that ended at the start of the quiet hours', () => {
		expect(daySpan(quiet, at(25, 1))).toEqual(span(at(24, 7, 30), at(24, 22, 30)));
		expect(nightSpan(quiet, at(25, 1))).toEqual(span(at(24, 22, 30), at(25, 7, 30)));
	});
	// contract-test: tooling
	it('quiet hours that start after midnight', () => {
		const late = { start: '0:30', end: '8:00' };
		expect(nightSpan(late, at(24, 9))).toEqual(span(at(24, 0, 30), at(24, 8)));
		expect(daySpan(late, at(24, 21))).toEqual(span(at(24, 8), at(25, 0, 30)));
	});
	// contract-test: tooling
	it('keeps the clock times when the clock changes', () => {
		const night = nightSpan(quiet, new Date(2026, 9, 25, 9));
		expect(new Date(night.from).getHours()).toBe(22);
		expect(new Date(night.to).getHours()).toBe(7);
	});
});

describe('the chats of that time', () => {
	const card = (id: string, time: Date, state: TimelineCard['state'] = 'done', source: TimelineCard['source'] = 'chat') =>
		({ id, title: id, state, source, time: time.getTime() }) as TimelineCard;

	// contract-test: tooling
	it('only finished chats, from the first minute up to the end, order kept', () => {
		const cards = [
			card('after', at(24, 7, 30)),
			card('last', at(24, 7, 29)),
			card('running', at(24, 3), 'running'),
			card('question', at(24, 2), 'needs_you'),
			card('workflow', at(24, 2), 'done', 'workflow_run'),
			card('first', at(23, 22, 30)),
			card('before', at(23, 22, 29))
		];
		expect(finishedIn(cards, nightSpan(quiet, at(24, 8))).map((c) => c.id)).toEqual(['last', 'first']);
	});
});

describe('what is planned for today', () => {
	// contract-test: tooling
	it('from midnight to midnight, also on the longer day of a clock change', () => {
		const card = (id: string, time: Date) => ({ id, title: id, state: 'next', source: 'reminder', time: time.getTime() }) as TimelineCard;
		const ids = (cards: TimelineCard[], now: Date) => dueToday(cards, now).map((c) => c.id);
		const cards = [card('yesterday', at(23, 23, 59)), card('date only', at(24, 0)), card('late', at(24, 23, 59)), card('tomorrow', at(25, 0))];
		expect(ids(cards, at(24, 8))).toEqual(['date only', 'late']);
		const autumn = (day: number, hours: number) => card(`${day} ${hours}`, new Date(2026, 9, day, hours));
		expect(ids([autumn(25, 0), autumn(25, 23), autumn(26, 0)], new Date(2026, 9, 25, 9))).toEqual(['25 0', '25 23']);
	});
});
