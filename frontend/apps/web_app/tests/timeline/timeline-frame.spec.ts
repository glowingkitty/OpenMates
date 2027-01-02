/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens
/**
 * The first drawing of /dev/timeline for a signed-in person: the top bar, the line and the three
 * buttons stand before the interface is loaded, keep their places to the pixel when it takes over,
 * and a button that was pressed too early still does what it says.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { interceptShell } = require('./helpers/held-interface');

const { email, password, otpKey } = getTestAccount();
const VIEWPORTS = [
	{ name: 'phone', width: 390, height: 844 },
	{ name: 'laptop', width: 1280, height: 800 }
];
/** Every part of the frame and the real one that takes its place. */
const PARTS = [
	['tl-frame-menu', 'tl-menu'],
	['tl-frame-name', 'tl-project-name'],
	['tl-frame-profile', 'tl-profile'],
	['tl-frame-line', 'tl-rail'],
	['tl-frame-type', 'tl-type'],
	['tl-frame-mic', 'tl-mic'],
	['tl-frame-plus', 'tl-plus']
];

/** Left, top, width and height, rounded to half a pixel. */
async function place(page: Page, testid: string): Promise<number[]> {
	const box = await page.getByTestId(testid).first().boundingBox();
	if (!box) throw new Error(`${testid} is not on the page`);
	return [box.x, box.y, box.width, box.height].map((n) => Math.round(n * 2) / 2);
}

test.afterEach(({ page }: { page: Page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

// contract-test: tooling
test('timeline: the frame is the first drawing and nothing moves when the interface takes over', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const keep = async (name: string): Promise<void> =>
		testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });

	for (const viewport of VIEWPORTS) {
		await test.step(viewport.name, async () => {
			await page.setViewportSize(viewport);
			let release: () => void = () => undefined;
			const held = new Promise<void>((resolve) => (release = resolve));
			const hits = await interceptShell(page, async (route: { continue: () => Promise<void> }) => {
				await held;
				await route.continue();
			});
			await page.goto('/dev/timeline?day=day&theme=light', { waitUntil: 'commit' });
			await expect(page.getByTestId('tl-frame')).toBeVisible({ timeout: 60_000 });
			await expect.poll(hits, { timeout: 60_000 }).toBeGreaterThan(0);
			await page.evaluate(() => document.fonts.ready);
			await expect(page.getByTestId('tl-frame').locator('.pull'), 'the handle is there from the start').toBeVisible();
			const before = Object.fromEntries(await Promise.all(PARTS.map(async ([mine, real]) => [real, await place(page, mine)])));
			await keep(`frame-${viewport.name}`);
			await page.getByTestId('tl-frame-plus').click();
			release();
			await expect(page.getByTestId('tl-frame')).toHaveCount(0, { timeout: 60_000 });
			await expect(page.getByTestId('tl-plus'), 'the early press opens the menu').toHaveAttribute('aria-expanded', 'true');
			await page.getByTestId('tl-plus').click();
			await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
			const after = Object.fromEntries(await Promise.all(PARTS.map(async ([, real]) => [real, await place(page, real)])));
			await keep(`taken-over-${viewport.name}`);
			expect(after).toEqual(before);
			await page.unrouteAll({ behavior: 'ignoreErrors' });
		});
	}
});
