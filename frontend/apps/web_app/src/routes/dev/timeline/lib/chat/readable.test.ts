// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { isReadable } from './readable';

describe('the text of a stored message', () => {
	it('is shown when it has words', () => expect(isReadable('On 14 March 1879.')).toBe(true));
	it('is not shown while the key of its chat is on the way', () => expect(isReadable('[Decrypting...]')).toBe(false));
	it('is not shown when it is only the mark of a visitor\'s chat', () => expect(isReadable('{"type":"anonymous_feature_notice"}')).toBe(false));
	it('is shown when somebody only writes about that text', () =>
		expect(isReadable('Why do I read [Decrypting...] here?')).toBe(true));
	it('is not shown when it is empty or missing', () => {
		for (const nothing of ['', '  \n', null, undefined]) expect(isReadable(nothing)).toBe(false);
	});
});
