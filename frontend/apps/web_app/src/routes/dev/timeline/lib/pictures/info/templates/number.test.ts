// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { askedOf, lengths } from './number';

describe('bars of compared numbers', () => {
	it('measures all by the longest', () => {
		expect(lengths([50, 200, 0])).toEqual([25, 100, 0]);
	});
	it('has nothing to draw when all are zero', () => {
		expect(lengths([0, 0])).toEqual([0, 0]);
	});
});

describe('the bar that was asked about', () => {
	const months = [{ text: '€368', v: 368 }, { text: '€412', v: 412 }];
	it('is the one with the number itself, wherever it stands', () => {
		expect(askedOf('€412', months)).toBe(1);
		expect(askedOf('412 euros', [...months].reverse())).toBe(0);
		expect(askedOf('12.840,5 kWh', [{ text: '2.310 kWh', v: 2310 }, { text: 'das meiste', v: 12840.5 }])).toBe(1);
	});
	it('is found when it is written with a fraction', () => {
		const rice = [{ text: '1½ cups', v: 1.5 }, { text: '1¼ cups', v: 1.25 }, { text: '¾ cup', v: 0.75 }];
		expect(askedOf('1½ cups of water', rice)).toBe(0);
		expect(askedOf('1.25 cups', rice)).toBe(1);
		expect(askedOf('¾ cup of water', rice)).toBe(2);
	});
	it('is none when none or several have it', () => {
		expect(askedOf('€780', months)).toBe(-1);
		expect(askedOf('€412', [...months, { text: '€412', v: 412 }])).toBe(-1);
		expect(askedOf('most', [{ text: 'much', v: 1 }, { text: 'more', v: 2 }])).toBe(-1);
	});
});
