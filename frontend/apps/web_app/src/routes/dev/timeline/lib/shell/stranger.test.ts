// contract-test-file: tooling
import { afterEach, describe, expect, it, vi } from 'vitest';

const login = vi.hoisted(() => ({ last: null as string | null }));
vi.mock('@openmates/ui/src/utils/lastAuthMethod', () => ({ getLastAuthMethod: () => login.last }));

import { GUEST_KEY, isStranger } from './stranger';

/** Read, not run: the module brings all of the encryption with it. */
const [source] = Object.values(
	import.meta.glob<string>('../../../../../../../../packages/ui/src/services/anonymousChatKeyWrapping.ts', { query: '?raw', import: 'default', eager: true })
);

function browser(last: string | null, session: Record<string, string>): void {
	login.last = last;
	vi.stubGlobal('sessionStorage', { getItem: (key: string) => session[key] ?? null });
}

describe('who opens the page', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('knows the key of the chats without an account by its real name', () => {
		expect(source).toContain(`ANONYMOUS_SESSION_KEY_STORAGE = "${GUEST_KEY}"`);
	});
	it('is a stranger only without an earlier login and without own chats in this tab', () => {
		browser(null, {});
		expect(isStranger()).toBe(true);
		browser('email', {});
		expect(isStranger()).toBe(false);
		browser(null, { [GUEST_KEY]: 'key' });
		expect(isStranger()).toBe(false);
	});
});
