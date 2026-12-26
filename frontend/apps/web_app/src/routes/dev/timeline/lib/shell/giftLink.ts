/**
 * The link of a gift card, `/#gift-card=ABCD-EFGH-2345`. Its code is kept before anybody is signed
 * in: a sign-up names it to the server and redeems it at its end (Signup.svelte), and after a login
 * the page for redeeming opens with it (AppEvents.svelte).
 */
import { markPendingGiftCardRedemption } from '@openmates/ui/src/stores/serverStatusStore';

/** The code of a gift card as it is printed: three groups of four, without 0, 1, I, O. */
const GIFT_CODE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const LINK = /^#\/?(gift-card=.*)$/;

/** Undefined for another address, null for a gift card link whose code is none. */
export function giftCodeOf(hash: string): string | null | undefined {
	const [, given] = LINK.exec(hash) ?? [];
	if (given === undefined) return undefined;
	const code = (new URLSearchParams(given).get('gift-card') ?? '').toUpperCase();
	return GIFT_CODE.test(code) ? code : null;
}

export function keepGiftCode(hash: string): void {
	const code = giftCodeOf(hash);
	if (code) markPendingGiftCardRedemption(code);
}
