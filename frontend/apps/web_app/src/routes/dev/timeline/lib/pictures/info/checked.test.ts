// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import description from '../../../../../../../../../../shared/config/answer_picture.schema.json';
import { KNOWN, checkedPicture, fits, type Rule } from './checked';
import { templateOf } from './registry';

const fact = { template: 'fact', lang: 'en', about: 'Capital of Australia', answer: 'Canberra', emoji: '🇦🇺', ground: 'dark' };
const note = { kind: 'note', title: 'Since', text: 'It has been the capital since 1913.' };

describe('picture data from the server', () => {
	it('has a template for every form that the server may choose', () => {
		for (const form of description.oneOf) expect(templateOf(form.title), form.title).toBeDefined();
	});
	it('passes as it is when it fits', () => {
		expect(checkedPicture(fact)).toBe(fact);
		expect(checkedPicture({ ...fact, more: [note] })).toBeDefined();
	});
	it.each([
		['nothing', null],
		['a list', [fact]],
		['a template that is not known', { ...fact, template: 'poster' }],
		['a template that only this device fills', { template: 'flight', lang: 'en' }],
		['a missing field', { template: 'fact', lang: 'en' }],
		['a field that is not described', { ...fact, style: 'color:red' }],
		['a field of an inner part that is not described', { ...fact, more: [{ ...note, html: '<b>' }] }],
		['a text that is too long', { ...fact, answer: 'x'.repeat(29) }],
		['an empty text', { ...fact, answer: '' }],
		['a number instead of words', { ...fact, answer: 7 }],
		['words instead of an emoji', { ...fact, emoji: '<img>' }],
		['a colour that is not one of the four', { ...fact, ground: '#ff0000' }],
		['too many parts', { ...fact, more: [note, note, note, note] }]
	])('is no picture with %s', (_, data) => expect(checkedPicture(data)).toBeUndefined());
	it('allows nothing by a rule it does not know', () => {
		expect(fits('a', { type: 'string', format: 'uri' } as never)).toBe(false);
	});
	it('knows every rule of the description', () => {
		const walk = (rule: Rule): boolean =>
			Object.keys(rule).every((word) => KNOWN.includes(word)) &&
			[...Object.values(rule.properties ?? {}), ...(rule.items ? [rule.items] : []), ...(rule.oneOf ?? [])].every(walk);
		for (const form of description.oneOf) expect(walk(form as unknown as Rule), form.title).toBe(true);
	});
});
