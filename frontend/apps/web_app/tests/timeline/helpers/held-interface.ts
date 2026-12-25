/** Holds back the one script with the interface of /dev/timeline, found by a test id in its code. */
import type { Page, Route } from '@playwright/test';

const SHELL_MARK = 'tl-signed-out';

/** Lets every script through except the one that holds the interface, which goes to `onShell`. */
async function interceptShell(page: Page, onShell: (route: Route) => Promise<void>): Promise<() => number> {
	let hits = 0;
	await page.route('**/*.js', async (route: Route) => {
		// It is found: the rest loads as always, without a detour through the test for each of the many scripts.
		if (hits) return route.continue();
		const response = await route.fetch();
		const body = await response.text();
		if (!body.includes(SHELL_MARK)) return route.fulfill({ response, body });
		hits++;
		return onShell(route);
	});
	return () => hits;
}

module.exports = { interceptShell };
