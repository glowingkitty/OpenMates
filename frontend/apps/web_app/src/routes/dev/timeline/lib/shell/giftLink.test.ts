// contract-test-file: tooling
/** The link of a gift card keeps its code for whoever signs up or in with it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mark = vi.hoisted(() => vi.fn());
vi.mock('@openmates/ui/src/stores/serverStatusStore', () => ({ markPendingGiftCardRedemption: mark }));

import { giftCodeOf, keepGiftCode } from './giftLink';

beforeEach(() => mark.mockClear());

describe('gift card link', () => {
	it.each(['#gift-card=AB23-CDEF-4567', '#/gift-card=ab23-cdef-4567', '#gift-card=AB23-CDEF-4567&from=mail', '#gift-card=AB23%2DCDEF%2D4567'])('reads %s', (hash) => {
		expect(giftCodeOf(hash)).toBe('AB23-CDEF-4567');
		keepGiftCode(hash);
		expect(mark).toHaveBeenCalledExactlyOnceWith('AB23-CDEF-4567');
	});
	it.each(['#gift-card=', '#gift-card=nonsense', '#gift-card=AB01-CDEF-4567', '#gift-card=%'])('keeps nothing of %s, which has no code', (hash) => {
		expect(giftCodeOf(hash)).toBeNull();
		keepGiftCode(hash);
		expect(mark).not.toHaveBeenCalled();
	});
	it.each(['', '#chat-id=c1', '#pair=ABC123', '#signup/basics'])('is not %s', (hash) => {
		expect(giftCodeOf(hash)).toBeUndefined();
		keepGiftCode(hash);
		expect(mark).not.toHaveBeenCalled();
	});
});
