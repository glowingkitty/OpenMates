import { describe, expect, it } from 'vitest';
import { usualDayPart } from './usualHours';

const at = (hours: number, minutes: number) => usualDayPart(new Date(2026, 11, 25, hours, minutes));

describe('the part of the day by the usual hours', () => {
	// contract-test: tooling
	it('is morning for three hours from 7:30', () => {
		expect(at(7, 30)).toBe('morning');
		expect(at(10, 29)).toBe('morning');
		expect(at(10, 30)).toBe('day');
	});
	// contract-test: tooling
	it('is evening for four hours up to 22:30', () => {
		expect(at(18, 29)).toBe('day');
		expect(at(18, 30)).toBe('evening');
		expect(at(22, 29)).toBe('evening');
	});
	// contract-test: tooling
	it('is never night: the plain dark timeline shows', () => {
		for (const [h, m] of [[22, 30], [23, 59], [0, 0], [7, 29]]) expect(at(h, m)).toBe('awake');
	});
});
