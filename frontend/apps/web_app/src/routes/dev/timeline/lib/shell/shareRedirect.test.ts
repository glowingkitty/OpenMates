/** The address that the server's share pages send the browser to leads to the shared chat or result. */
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
		for (const hash of ['', '#chat-id=c1', '#share-chat-id=', '#share-chat-id=abc', '#share-chat-id=a/b&key=k', '#share-chat-id=..%2Fx&key=k', '#embed-id=a/b&key=k', '#embed-id=']) {
			expect(shareRedirect(hash)).toBeNull();
		}
	});
});

describe('the address of a shared result', () => {
	// contract-test: tooling
	it('leads to the share page of the result with the key after the #', () => {
		expect(shareRedirect('#embed-id=e1&fullscreen=true&key=K3y_x')).toBe('/share/embed/e1#key=K3y_x');
		expect(shareRedirect('#embed-id=e1&key=k')).toBe('/share/embed/e1#key=k');
	});
	// contract-test: tooling
	it('leads to the share page without a key when the link has none', () => {
		expect(shareRedirect('#embed-id=e1')).toBe('/share/embed/e1');
		expect(shareRedirect('#embed-id=e1&fullscreen=true')).toBe('/share/embed/e1');
	});
});
