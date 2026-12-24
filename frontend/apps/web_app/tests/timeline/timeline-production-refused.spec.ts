/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=static page without sound
/**
 * /dev/timeline must stay refused on production hosts: the folder ships inside the release
 * bundle, so the /dev layout is the only thing between a production visitor and the preview.
 *
 * The production host names are served from this run's own build: every request of the page is
 * answered from the isolated web server or dropped, so nothing reaches a real server. The dev
 * host name goes through the same path as the control: there the interface must mount, which
 * proves that the refusal comes from the host name and not from a broken page.
 *
 * The /dev layout also lets *.vercel.app addresses through, where a production build would talk
 * to the production API. For that the route has its own guard on the API address. An isolated
 * build carries the local API address, so the second test swaps that address in the served
 * scripts for the production one: the guard that runs is the built one, and requests to any
 * other host are still dropped.
 */
export {};
import type { APIResponse, Browser, Page, Route, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { createIsolatedBrowserContext, declareTestState } = require('../helpers/chat-test-helpers');

const visitorState = declareTestState({
	auth: 'signed-out visitor',
	browserStorage: 'fresh',
	account: 'none',
	chat: 'none',
	notifications: 'none',
	securityReminders: 'none'
});

const PRODUCTION_HOSTS = ['app.openmates.org', 'openmates.org'];
const DEV_HOST = 'app.dev.openmates.org';
/** Anything the timeline route draws: its root (class fixed by CONTRACT.md) or a not-built part. */
const MOUNTED = '.tl-root, [data-testid="tl-not-built"]';

const PREVIEW_HOST = 'timeline-check.vercel.app';
const BUILT_API = 'http://localhost:8000';
const PRODUCTION_API = 'https://api.openmates.org';

/**
 * A browser opens six connections to one host; route.fetch() has no such limit. Several hundred
 * at once overrun the run's small web server, and the page waits a minute for the late ones.
 */
const CONNECTIONS = 6;

function limiter(size: number): <T>(work: () => Promise<T>) => Promise<T> {
	let active = 0;
	const waiting: Array<() => void> = [];
	return async (work) => {
		if (active >= size) await new Promise<void>((resolve) => waiting.push(resolve));
		else active += 1;
		try {
			return await work();
		} finally {
			// The slot goes straight to the next one waiting, or is given back.
			const next = waiting.shift();
			if (next) next();
			else active -= 1;
		}
	};
}

/**
 * Opens /dev/timeline under `host`, answered by the run's own build. With `swapped`, scripts are
 * served with the production API address, and every script that contained the built one is listed.
 */
async function openAs(browser: Browser, host: string, swapped?: string[]): Promise<Page> {
	const base = process.env.PLAYWRIGHT_TEST_BASE_URL;
	if (!base) throw new Error('PLAYWRIGHT_TEST_BASE_URL is required.');
	const context = await createIsolatedBrowserContext(browser, visitorState, {
		viewport: { width: 390, height: 844 },
		serviceWorkers: 'block'
	});
	// route() does not see WebSockets: close them here so none can leave the run.
	await context.routeWebSocket(/.*/, (socket: { close: () => void }) => socket.close());
	const limited = limiter(CONNECTIONS);
	await context.route('**/*', async (route: Route) => {
		const url = new URL(route.request().url());
		if (url.hostname !== host) return route.abort();
		const target = new URL(url.pathname + url.search, base).href;
		const response: APIResponse = await limited(() => route.fetch({ url: target }));
		if (swapped && url.pathname.endsWith('.js')) {
			const script = await response.text();
			if (script.includes(BUILT_API)) {
				swapped.push(url.pathname);
				return route.fulfill({ response, body: script.replaceAll(BUILT_API, PRODUCTION_API) });
			}
		}
		return route.fulfill({ response });
	});
	const page = await context.newPage();
	logPage(page, host);
	await page.addInitScript((mounted: string) => {
		const seen = window as unknown as { timelineSeen?: boolean };
		new MutationObserver(() => {
			if (document.querySelector(mounted)) seen.timelineSeen = true;
		}).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-testid'] });
	}, MOUNTED);
	await page.goto(`https://${host}/dev/timeline`);
	return page;
}

/** Requests of a page that have neither finished nor failed, by address, with their start time. */
const unfinished = new WeakMap<Page, Map<object, { path: string; since: number }>>();

/** Prints what a page is still loading: tells a slow load from a page that drew nothing. */
function logUnfinished(page: Page, name: string): void {
	const open = [...(unfinished.get(page)?.values() ?? [])];
	const list = open.slice(0, 20).map((entry) => `${entry.path} (${Date.now() - entry.since} ms)`);
	console.log(`[${name}] ${open.length} requests unfinished${list.length ? `: ${list.join(', ')}` : ''}`);
}

/** Prints page errors and failed requests: an empty page says nothing by itself. */
function logPage(page: Page, name: string): void {
	const open = new Map<object, { path: string; since: number }>();
	unfinished.set(page, open);
	page.on('request', (request) => open.set(request, { path: new URL(request.url()).pathname, since: Date.now() }));
	page.on('requestfinished', (request) => open.delete(request));
	page.on('pageerror', (error) => console.log(`[${name}] page error: ${error.stack ?? error.message}`));
	page.on('console', (message) => {
		if (message.type() === 'error') console.log(`[${name}] console: ${message.text().slice(0, 600)}`);
	});
	page.on('requestfailed', (request) => {
		open.delete(request);
		// Host, path and the network error only: no query, headers or body.
		const { host, pathname } = new URL(request.url());
		const reason = request.failure()?.errorText ?? 'unknown';
		console.log(`[${name}] load failed: ${host}${pathname} ${reason}`);
	});
}

/**
 * Asserts that the timeline was at no moment in the page: not since it was opened (a flash before
 * the refusal counts) and not in the next five seconds, while late scripts may still arrive.
 */
async function expectNeverMounted(page: Page, name: string): Promise<void> {
	const seen = await page.evaluate(
		() =>
			new Promise<boolean>((resolve) => {
				const state = window as unknown as { timelineSeen?: boolean };
				const until = performance.now() + 5_000;
				const check = () => {
					if (state.timelineSeen) resolve(true);
					else if (performance.now() > until) resolve(false);
					else requestAnimationFrame(check);
				};
				check();
			})
	);
	expect(seen, `${name}: the timeline must never mount`).toBe(false);
	await expect(page.locator(MOUNTED), `${name}: the timeline must not mount`).toHaveCount(0);
}

/** The page may still be loading scripts; let go of those requests before closing. */
async function closeQuietly(page: Page): Promise<void> {
	await page.context().unrouteAll({ behavior: 'ignoreErrors' });
	await page.context().close();
}

// contract-test: tooling
test('timeline: /dev/timeline opens signed out from the plain address of the run', async (
	{ browser }: { browser: Browser },
	testInfo: TestInfo
) => {
	test.setTimeout(3 * 60_000);
	// No host swap and no dropped requests: tells a broken page from a side effect of the tests below.
	const context = await createIsolatedBrowserContext(browser, visitorState, { viewport: { width: 390, height: 844 } });
	const page = await context.newPage();
	logPage(page, 'plain');
	await page.goto(new URL('/dev/timeline', process.env.PLAYWRIGHT_TEST_BASE_URL).href);
	try {
		await expect(page.locator(MOUNTED).first(), 'the interface mounts').toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
	} finally {
		logUnfinished(page, 'plain');
		await testInfo.attach('plain.png', { body: await page.screenshot(), contentType: 'image/png' });
		await context.close();
	}
});

// contract-test: tooling
test('timeline: /dev/timeline is refused on production hosts and mounts on the dev host', async (
	{ browser }: { browser: Browser },
	testInfo: TestInfo
) => {
	test.setTimeout(5 * 60_000);
	for (const host of PRODUCTION_HOSTS) {
		const page = await openAs(browser, host);
		await expect(page.getByRole('heading', { name: 'Not Available' }), host).toBeVisible({ timeout: 60_000 });
		await expectNeverMounted(page, host);
		await testInfo.attach(`${host}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		await closeQuietly(page);
	}
	const dev = await openAs(browser, DEV_HOST);
	try {
		await expect(dev.locator(MOUNTED).first(), 'control: mounts on the dev host').toBeVisible({ timeout: 60_000 });
	} finally {
		logUnfinished(dev, DEV_HOST);
	}
	await testInfo.attach(`${DEV_HOST}.png`, { body: await dev.screenshot(), contentType: 'image/png' });
	await closeQuietly(dev);
});

// contract-test: tooling
test('timeline: a build that talks to the production API shows one line and no timeline', async (
	{ browser }: { browser: Browser },
	testInfo: TestInfo
) => {
	test.setTimeout(5 * 60_000);
	const refusal = '[data-testid="tl-development-only"]';

	const swapped: string[] = [];
	const production = await openAs(browser, PREVIEW_HOST, swapped);
	await expect(production.locator(refusal)).toHaveText('The timeline is development only.', { timeout: 60_000 });
	await expectNeverMounted(production, 'production API');
	expect(swapped.length, 'the built API address was found and swapped').toBeGreaterThan(0);
	await testInfo.attach('production-api.png', { body: await production.screenshot(), contentType: 'image/png' });
	await closeQuietly(production);

	// Control: same address, build untouched. The refusal must come from the API address alone.
	const control = await openAs(browser, PREVIEW_HOST);
	try {
		await expect(control.locator(MOUNTED).first(), 'control: mounts with the local API').toBeVisible({ timeout: 60_000 });
		// The watcher that found nothing above does see a timeline that is there.
		await control.waitForFunction(() => (window as unknown as { timelineSeen?: boolean }).timelineSeen === true);
	} finally {
		logUnfinished(control, PREVIEW_HOST);
	}
	await expect(control.locator(refusal)).toHaveCount(0);
	await testInfo.attach('local-api.png', { body: await control.screenshot(), contentType: 'image/png' });
	await closeQuietly(control);
});
