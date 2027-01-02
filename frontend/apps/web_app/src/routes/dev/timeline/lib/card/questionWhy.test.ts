// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { whyOf } from './questionWhy';

describe('the sentence under a question', () => {
	it('is the last paragraph before the question', () => {
		expect(whyOf('First part.\n\nThe form needs **your** address.')).toBe('The form needs your address.');
	});
	it('is never a separator line', () => {
		for (const line of ['---', '***', '- - -', '___', '=====']) {
			expect(whyOf(`The form needs your address.\n\n${line}`)).toBe('The form needs your address.');
			expect(whyOf(`The form needs your address.\n${line}\n`)).toBe('The form needs your address.');
		}
	});
	it('keeps a hyphen inside the words and never explains with a list or table', () => {
		expect(whyOf('A well-known form.')).toBe('A well-known form.');
		expect(whyOf('Two are missing:\n- name\n- address')).toBe('');
		expect(whyOf('Intro words.\n\n| a | b |\n|---|---|\n| 1 | 2 |')).toBe('Intro words.');
	});
	it('shows links as their words', () => {
		expect(whyOf('See [the guide](https://example.org/x) or https://example.org/y now.')).toBe('See the guide or now.');
	});
	it('is at most two sentences', () => {
		expect(whyOf('One. Two! Three? Four.')).toBe('One. Two!');
	});
	it('is empty when only a separator stands there', () => {
		expect(whyOf('---')).toBe('');
		expect(whyOf('')).toBe('');
	});
});
