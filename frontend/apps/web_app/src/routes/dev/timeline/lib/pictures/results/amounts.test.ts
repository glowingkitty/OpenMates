// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { amountOf, lasting } from './amounts';

describe('amounts of a recipe', () => {
	it('has the unit in the form that fits the number, English and German', () => {
		expect([amountOf(4, 'cup'), amountOf('2', 'leaf'), amountOf(3, 'Tasse'), amountOf(1.5, 'Dose')]).toEqual(['4 cups', '2 leaves', '3 Tassen', '1½ Dosen']);
		expect([amountOf(1, 'cups'), amountOf(1, 'Zehen'), amountOf(800, 'g'), amountOf(2, 'EL'), amountOf(2, 'Bund')]).toEqual(['1 cup', '1 Zehe', '800 g', '2 EL', '2 Bund']);
	});

	it('writes halves and quarters as one would', () => {
		expect([amountOf(0.5, 'cup'), amountOf(0.25, 'cups'), amountOf('0,5', 'Tasse'), amountOf(2.25, 'cup'), amountOf(0.3, 'l')]).toEqual(['½ cup', '¼ cup', '½ Tasse', '2¼ cups', '0.3 l']);
	});

	it('leaves words and missing parts alone', () => {
		expect([amountOf('a little', ''), amountOf(undefined, 'pinch'), amountOf(3, ''), amountOf('1/2', 'cup'), amountOf(undefined, '')]).toEqual(['a little', 'pinch', '3', '1/2 cup', '']);
	});

	it('writes a long time in hours and minutes', () => {
		expect([35, 90, 120, 795].map((m) => Object.values(lasting(m)).join(' '))).toEqual(['35 minutes', '90 minutes', '2 hours', '13 h 15 min']);
	});
});
