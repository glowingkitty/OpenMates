// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { beginAt, shownFrom, type Fits } from './twoLines';

/** A bar whose lines hold 20 letters, broken between words as a browser does. */
const fits: Fits = (text, lines) => {
	let used = 1;
	let line = 0;
	for (const word of text.split(' ')) {
		if (line && line + 1 + word.length > 20) {
			used++;
			line = 0;
		}
		line += (line ? 1 : 0) + word.length;
	}
	return used <= lines;
};
const shown = (text: string, from = 0): string => shownFrom(text, beginAt(text, from, fits));

describe('the two lines of the call bar', () => {
	it('shows a short message whole', () => {
		expect(shown('All three are on their way.')).toBe('All three are on their way.');
	});

	it('shows the last sentences that fit, whole and without dots', () => {
		expect(shown('There are three directions to pick from. One is blue. Which one is it?')).toBe('One is blue. Which one is it?');
	});

	it('says that something came before when the last sentence is too long', () => {
		const text = 'Hello. I only miss one train receipt so please take a photo of it when you have a minute.';
		const words = shown(text);
		expect(words.startsWith('… ')).toBe(true);
		expect(text.endsWith(words.slice(2))).toBe(true);
		expect(fits(words, 2)).toBe(true);
	});

	it('keeps its beginning while words arrive and moves up one line when full', () => {
		const words = 'please find a train to Hamburg for tomorrow morning and book a seat at the window'.split(' ');
		let from = 0;
		const begins: number[] = [];
		words.forEach((_, i) => {
			const text = words.slice(0, i + 1).join(' ');
			from = beginAt(text, from, fits);
			expect(fits(shownFrom(text, from), 2)).toBe(true);
			if (begins.at(-1) !== from) begins.push(from);
		});
		expect(begins.length).toBeGreaterThan(1);
		expect(begins.length).toBeLessThan(5);
	});

	it('leaves one endless word as it is', () => {
		expect(beginAt('a'.repeat(90), 0, () => false)).toBe(0);
	});
});
