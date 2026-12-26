/** The address that the server's share page sends the browser to leads to the shared chat. */
import { describe, expect, it } from 'vitest';
import { shareRedirect } from './shareRedirect';

describe('the address of a shared chat', () => {
	// contract-test: tooling
	it('leads to the share page with the key after the #', () => {
		expect(shareRedirect('#share-chat-id=abc-1&key=K3y_x')).toBe('/share/chat/abc-1#key=K3y_x');
		expect(shareRedirect('#share-chat-id=abc&key=k&messageid=m1')).toBe('/share/chat/abc#key=k&messageid=m1');
	});
	// contract-test: tooling
	it('is nothing for another address or an id that is no id', () => {
		for (const hash of ['', '#chat-id=c1', '#share-chat-id=', '#share-chat-id=abc', '#share-chat-id=a/b&key=k', '#share-chat-id=..%2Fx&key=k']) {
			expect(shareRedirect(hash)).toBeNull();
		}
	});
});
