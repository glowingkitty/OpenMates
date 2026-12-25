// contract-test-file: tooling
/** Which form a notice takes, and when a pulled card leaves. */
import { describe, expect, it } from 'vitest';
import { followed, leaves, opacityAt } from './drag';
import { actionGlyph, buttonsBelow, formOf, hasGoneOut, tileOf } from './form';

const act = (): void => undefined;

describe('formOf', () => {
	it('shows a chat only when it knows which one', () => {
		expect(formOf({ type: 'chat_message', message: 'x', chatId: 'sample' })).toBe('chat');
		expect(formOf({ type: 'chat_message', message: 'x' })).toBe('line');
	});
	it('keeps a few words small and gives more its own card', () => {
		expect(formOf({ type: 'success', message: 'Saved' })).toBe('line');
		expect(formOf({ type: 'success', message: 'x'.repeat(61) })).toBe('action');
		expect(formOf({ type: 'info', title: 'A', message: 'B' })).toBe('action');
	});
	it('gives everything that can be tapped a card', () => {
		expect(formOf({ type: 'error', message: 'x', actionLabel: 'Go', onAction: act })).toBe('action');
		expect(formOf({ type: 'info', message: 'x', messageLink: { label: 'More', href: '/legal' } })).toBe('action');
	});
	it('says a lost connection in one line', () => {
		expect(formOf({ type: 'connection', title: 'Offline', message: 'Trying again' })).toBe('line');
	});
});

describe('buttons and icons', () => {
	it('puts the button below when the text or its label needs the width', () => {
		expect(buttonsBelow({ type: 'info', message: 'Short', actionLabel: 'Load' })).toBe(false);
		expect(buttonsBelow({ type: 'info', message: 'x'.repeat(71), actionLabel: 'Load' })).toBe(true);
		expect(buttonsBelow({ type: 'info', message: 'Short', actionLabel: 'Stay signed in' })).toBe(true);
	});
	it('names what happens', () => {
		expect(actionGlyph({ type: 'error', message: '' })).toBe('rf');
		expect(actionGlyph({ type: 'auto_logout', message: '' })).toBe('ck');
		expect(actionGlyph({ type: 'info', message: '' })).toBe('ri');
		expect(tileOf({ type: 'warning', message: '' })).toEqual({ glyph: 'bg', tone: 'warn' });
	});
});

describe('hasGoneOut', () => {
	it('is true only without a failure at the field or in the short line', () => {
		expect(hasGoneOut({ notSent: null, toast: null })).toBe(true);
		expect(hasGoneOut({ notSent: null, toast: {} })).toBe(true);
		expect(hasGoneOut({ notSent: '', toast: null })).toBe(false);
		expect(hasGoneOut({ notSent: null, toast: { error: true } })).toBe(false);
	});
});

describe('pulling a card', () => {
	it('leaves far up or on a fast flick, never downwards', () => {
		expect(leaves(-47, 2_000)).toBe(true);
		expect(leaves(-46, 2_000)).toBe(false);
		expect(leaves(-15, 30)).toBe(true);
		expect(leaves(-14, 10)).toBe(false);
		expect(leaves(followed(400), 10)).toBe(false);
	});
	it('follows upwards one to one, gives little downwards, fades only near the end', () => {
		expect(followed(-30)).toBe(-30);
		expect(followed(100)).toBeCloseTo(18);
		expect(opacityAt(-48)).toBe(1);
		expect(opacityAt(-500)).toBe(0.25);
	});
});
