/** Every page under /dev except the timeline address stays closed on the production host. */
import { describe, expect, it } from 'vitest';
import { isDevHost } from './devHosts';

describe('the hosts of the pages under /dev', () => {
	// contract-test: tooling
	it('open on a developer machine and on dev and preview deployments', () => {
		for (const host of ['localhost', '127.0.0.1', 'app.dev.openmates.org', 'openmates-dev.example.org', 'x.vercel.app']) {
			expect(isDevHost(host)).toBe(true);
		}
	});
	// contract-test: tooling
	it('stay closed on the production hosts', () => {
		for (const host of ['openmates.org', 'app.openmates.org', 'www.openmates.org']) {
			expect(isDevHost(host)).toBe(false);
		}
	});
});
