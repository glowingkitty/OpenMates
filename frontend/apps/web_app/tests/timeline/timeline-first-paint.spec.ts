/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens
/**
 * /dev/timeline is never a white page: the top bar, the line and the three buttons are its first
 * drawing, signed out it ends at the welcome card and the existing login behind it, and a failed load shows a visible line.
 *
 * Needs no account and no API, only the built web app. The module with the interface is found by
 * a test id in its code, so the test does not depend on hashed file names.
 */
export {};
import type { Page, Route, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { interceptShell } = require('./helpers/held-interface');
const { passWelcomeCard } = require('../helpers/welcome-card');

const VIEWPORTS = [
	{ name: 'phone', width: 390, height: 844 },
	{ name: 'laptop', width: 1280, height: 800 }
];

const open = (page: Page) =>
	page.goto(`${process.env.PLAYWRIGHT_TEST_BASE_URL || ''}/dev/timeline?day=day`, { waitUntil: 'commit' });

// The page still asks for other scripts after a test has checked everything it is about. Those
// requests no longer matter, so an answer that comes too late for the closing page is dropped.
test.afterEach(({ page }: { page: Page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

async function keep(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(`${name}.png`, { path, contentType: 'image/png' });
}

for (const viewport of VIEWPORTS) {
	// contract-test: direct surface=gui.web assertions=auth.web.sign-in-frame
	test(`timeline first paint, signed out: ends at the login (${viewport.name})`, async (
		{ page }: { page: Page },
		testInfo: TestInfo
	) => {
		test.setTimeout(120_000);
		const errors: string[] = [];
		page.on('pageerror', (error) => errors.push(error.message));
		await page.setViewportSize(viewport);
		await open(page);
		await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-welcome')).toBeVisible();
		await keep(page, testInfo, `welcome-${viewport.name}`);
		await passWelcomeCard(page);
		await expect(page.getByTestId('tl-signed-out').locator('input[type="email"]')).toBeVisible({ timeout: 30_000 });
		await keep(page, testInfo, `signed-out-${viewport.name}`);
		const button = page.getByTestId('login-continue-button');
		const look = await button.evaluate((el: Element) => {
			const { backgroundColor } = getComputedStyle(el);
			return { backgroundColor, height: el.getBoundingClientRect().height };
		});
		expect(look.height, 'the login keeps the button size of the app').toBeGreaterThanOrEqual(40);
		expect(look.backgroundColor, 'the login keeps the button colour of the app').not.toBe('rgba(0, 0, 0, 0)');
		const report = await page.getByTestId('report-issue-button-shell').boundingBox();
		const form = await page.getByTestId('login-tabs').boundingBox();
		if (!report || !form) throw new Error('the report button and the login tabs must be on the page');
		expect(form.x, 'the login starts inside the window').toBeGreaterThanOrEqual(0);
		expect(form.x + form.width, 'the login ends inside the window').toBeLessThanOrEqual(viewport.width);
		const apart = report.y + report.height <= form.y || report.x + report.width <= form.x;
		expect(apart, 'the report button must not cover the login tabs').toBe(true);
		expect(errors, 'uncaught page errors').toEqual([]);
	});
}

for (const viewport of VIEWPORTS) {
	// contract-test: tooling
	test(`timeline first paint: the frame stands before the interface is loaded (${viewport.name})`, async (
		{ page }: { page: Page },
		testInfo: TestInfo
	) => {
		test.setTimeout(120_000);
		// Somebody who has signed in here before; what a stranger sees is in timeline-first-look.
		await page.addInitScript(() => localStorage.setItem('openmates:last-auth-method', 'email'));
		await page.setViewportSize(viewport);
		let release: () => void = () => undefined;
		const held = new Promise<void>((resolve) => (release = resolve));
		const hits = await interceptShell(page, async (route: Route) => {
			await held;
			await route.continue();
		});
		await open(page);
		const frame = page.getByTestId('tl-frame');
		await expect(frame).toBeVisible({ timeout: 60_000 });
		// The frame is there before the interface is even requested, so wait for the request to be held.
		await expect.poll(hits, { message: 'the interface must be requested and held', timeout: 60_000 }).toBeGreaterThan(0);
		for (const part of ['menu', 'name', 'profile', 'line', 'type', 'mic', 'plus'])
			await expect(page.getByTestId(`tl-frame-${part}`), part).toBeVisible();
		const words = viewport.name === 'laptop' ? ['Timeline', 'All projects'] : ['All projects'];
		expect((await frame.innerText()).split(/\s*\n\s*/).filter(Boolean), 'no line about loading').toEqual(words);
		await keep(page, testInfo, `frame-${viewport.name}`);
		release();
		await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
		await expect(frame).toHaveCount(0);
	});
}

// contract-test: tooling
test('timeline first paint: an interface that cannot be loaded shows a visible line', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(120_000);
	const hits = await interceptShell(page, (route: Route) => route.abort());
	await open(page);
	await expect(page.getByTestId('tl-load-error')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByTestId('tl-load-error')).toContainText('The timeline could not be loaded');
	expect(hits(), 'the interface must have been requested and refused').toBeGreaterThan(0);
	await keep(page, testInfo, 'load-error');
});
