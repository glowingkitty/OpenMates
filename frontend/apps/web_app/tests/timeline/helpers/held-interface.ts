/** Holds back the one script with the interface of /dev/timeline, found by a test id in its code. */
import type { Page, Response, Route } from '@playwright/test';

const SHELL_MARK = 'tl-signed-out';

/** The address of that script, from an ordinary visit in a window of its own, so nothing is stored for the test. */
async function findShell(page: Page): Promise<string> {
	const browser = page.context().browser();
	if (!browser) throw new Error('the test needs its browser to look for the interface');
	const context = await browser.newContext();
	try {
		const visit = await context.newPage();
		const found = visit.waitForResponse(
			async (response: Response) =>
				new URL(response.url()).pathname.endsWith('.js') && response.ok() && (await response.text()).includes(SHELL_MARK),
			{ timeout: 60_000 }
		);
		await visit.goto(`${process.env.PLAYWRIGHT_TEST_BASE_URL || ''}/dev/timeline?day=day`, { waitUntil: 'commit' });
		return new URL((await found).url()).pathname;
	} finally {
		await context.close();
	}
}

/**
 * Lets every script through except the one that holds the interface, which goes to `onShell`.
 * The script is looked up before: reading each of the many scripts on their way to the page kept it white for a minute.
 */
async function interceptShell(page: Page, onShell: (route: Route) => Promise<void>): Promise<() => number> {
	const shell = await findShell(page);
	let hits = 0;
	await page.route(
		(url: URL) => url.pathname === shell,
		(route: Route) => {
			hits++;
			return onShell(route);
		}
	);
	return () => hits;
}

module.exports = { interceptShell };
