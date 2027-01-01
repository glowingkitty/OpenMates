// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { dayName, heightOf, weekOf } from './weekUsage';

const now = new Date('2027-01-01T00:30:00Z');

describe('the use of the week', () => {
	it('names seven days, oldest first, also over the turn of the year', () => {
		const week = weekOf({ days: [{ date: '2027-01-01', total_credits: 5 }, { date: '2026-12-26', total_credits: 9 }, { date: '2026-12-25', total_credits: 99 }] }, now);
		expect(week.map(({ date }) => date)).toEqual(['2026-12-26', '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01']);
		expect(week.map(({ credits }) => credits)).toEqual([9, 0, 0, 0, 0, 0, 5]);
	});
	it('refuses an answer without days instead of claiming that nothing was used', () => {
		expect(() => weekOf({}, now)).toThrow();
	});
	it('draws the busiest day full, a small use visibly and no use not at all', () => {
		const week = [{ date: 'a', credits: 1000 }, { date: 'b', credits: 1 }, { date: 'c', credits: 0 }];
		expect(week.map((day) => heightOf(day, week))).toEqual([100, 4, 0]);
		expect(heightOf(week[2], [week[2]])).toBe(0);
	});
	it('names the day as the server counts it', () => {
		expect(dayName('2027-01-01')).toBe('Fri');
	});
});
