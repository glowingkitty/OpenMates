// contract-test-file: tooling
/** A large text and the small ones around it keep to the height of their place. */
import { describe, expect, it } from 'vitest';
import { linesOf } from './fitText';
import { stacked, type Big, type Small } from './stack';

const place = { height: 204, gap: 10 };
const big = (text: string): Big => ({ text, width: 214, most: 62, lines: 2, least: 42 });
const above = (text?: string): Small => ({ text, width: 214, settings: [[18, 1, 15], [18, 2, 14], [15, 2, 14]] });
const below = (text?: string): Small => ({ text, width: 214, settings: [[17, 2, 15], [17, 3, 14], [15, 3, 14]] });

function height(large: Big, set: ReturnType<typeof stacked>): number {
	const small = set.small.reduce((sum, one) => sum + (one ? place.gap + linesOf(one.text, one.size, 214) * one.size * 1.25 : 0), 0);
	return small + linesOf(large.text, set.size, large.width) * set.size * 1.02;
}

describe('texts above each other', () => {
	it.each([
		['Zoo visit in Rome', 'Day three', 'Opens at 09:30; the park around it is good for lunch'],
		['How many bones an adult has', '206 bones', 'Babies are born with around 300; many of them fuse over the years.'],
		['First possible end date', '30 June 2027', "Three months' written notice, to any month's end"]
	])('keep to their place, whole: %s', (about, answer, text) => {
		const set = stacked(place, big(answer), above(about), below(text));
		expect(set.small.map((one) => one?.text)).toEqual([about, text]);
		expect(height(big(answer), set)).toBeLessThanOrEqual(place.height);
		expect(set.size).toBeGreaterThanOrEqual(42);
	});
	it('leaves a short text at its largest size', () => {
		expect(stacked(place, big('17:00'), above('Tokyo'), below()).size).toBe(62);
	});
	it('makes the large text smaller when the small ones cannot give more', () => {
		const low = { height: 90, gap: 4 };
		const set = stacked(low, big('A long answer of words'), above('Something'));
		expect(set.size).toBeLessThan(42);
		expect(linesOf('A long answer of words', set.size, 214)).toBeLessThanOrEqual(2);
	});
});
