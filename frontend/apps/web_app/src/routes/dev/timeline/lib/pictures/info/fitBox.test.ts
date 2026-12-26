// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { fitBox, readable } from './fitBox';
import { linesOf } from './fitText';

const plain = (text: string) => text.replaceAll('­', '');

describe('letters that stay easy to read', () => {
	it('leaves words alone that have room', () => {
		expect(readable('Heizungswasser', 19, 290, 15)).toEqual({ text: 'Heizungswasser', size: 19 });
		expect(fitBox('Why the sky is blue', 88, 376, 330, 44).text).toBe('Why the sky is blue');
	});
	it.each(['Wärmepumpenheizung', 'Warmwasserbereitung', 'Verdichtungsprozess'])('puts a hyphen into %s instead of tiny letters', (word) => {
		const { text, size } = readable(word, 13.5, 75, 11);
		expect(size).toBeGreaterThanOrEqual(11);
		expect(text).toContain('­');
		expect(plain(text)).toBe(word);
	});
	it.each(['8,848.86 m', '384,400 km', '40 minutes', '1 234 567 km²'])('keeps the unit of %s on the line of the number', (text) => {
		for (const [most, width, height, easy] of [[56, 236, 150, 28], [76, 316, 150, 32], [22, 98, 80, 13], [88, 376, 330, 40], [32, 150, 130, 16]]) {
			const { text: drawn, size } = fitBox(text, most, width, height, easy);
			expect(drawn).toBe(text.replaceAll(' ', '\u00a0'));
			expect(linesOf(text, size, width)).toBe(1);
			expect(size).toBeGreaterThanOrEqual(easy / 2);
		}
	});
	it('sets a very long title on two lines, large in every size', () => {
		const word = 'Wärmepumpenaußeneinheiten';
		for (const [most, width, height, easy] of [[76, 316, 150, 32], [32, 158, 80, 16], [88, 376, 330, 40], [32, 150, 130, 16]]) {
			const { text, size } = fitBox(word, most, width, height, easy);
			expect(size).toBeGreaterThanOrEqual(easy);
			expect(plain(text)).toBe(word);
		}
	});
});
