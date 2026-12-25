// contract-test-file: tooling
/** The field after a message has left, for everything that can happen while it is on its way. */
import { describe, expect, it } from 'vitest';
import { closesAfterSending } from './closesAfterSending';

const field = { samePlace: false, stillOpen: true, empty: true, dictating: false };

describe('the text field once a message has left', () => {
	it('closes where the message was sent from', () => {
		expect(closesAfterSending({ ...field, samePlace: true })).toBe(true);
	});

	it('closes when the card of the question was opened before the question had left', () => {
		expect(closesAfterSending(field)).toBe(true);
	});

	it('stays open with new words for that card', () => {
		expect(closesAfterSending({ ...field, empty: false })).toBe(false);
	});

	it('stays open while something is dictated into it', () => {
		expect(closesAfterSending({ ...field, dictating: true })).toBe(false);
	});

	it('leaves a field alone that was opened later', () => {
		expect(closesAfterSending({ ...field, stillOpen: false })).toBe(false);
	});
});
