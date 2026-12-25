/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/** The first screen on every size, light and dark, as a visitor without an account sees it; see helpers/first-look.ts. */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { playServer } = require('./helpers/visitor');
const { expectLook } = require('./helpers/first-look');

const SIZES = [
	['iphone', 390, 844],
	['small-iphone', 375, 667],
	['ipad', 820, 1180],
	['ipad-wide', 1180, 820],
	['laptop', 1280, 800],
	['large-laptop', 1920, 1080]
] as const;

// contract-test: tooling
test('timeline: the first screen stands as corrected on every size', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	await playServer(page, { free: true, asked: [] });
	// The handle above the buttons belongs to an account; it must not show for a moment either.
	await page.addInitScript(() => {
		const seen = window as unknown as { handleSeen?: boolean };
		new MutationObserver(() => {
			if (document.querySelector('.tl-root .pull')) seen.handleSeen = true;
		}).observe(document, { childList: true, subtree: true });
	});
	for (const theme of ['light', 'dark']) {
		for (const [name, width, height] of SIZES) {
			await test.step(`${name}, ${theme}`, async () => {
				await page.setViewportSize({ width, height });
				await page.goto(`/dev/timeline?day=day&theme=${theme}`);
				await expect(page.getByTestId('tl-first')).toContainText('Ask me anything', { timeout: 90_000 });
				await expect(page.getByTestId('tl-first-name').locator('img')).toBeVisible();
				await testInfo.attach(`look-${name}-${theme}.png`, { body: await page.screenshot(), contentType: 'image/png' });
				expect(await page.evaluate(() => (window as unknown as { handleSeen?: boolean }).handleSeen ?? false), 'the handle never showed').toBe(false);
				await expectLook(page, { guest: true, dark: theme === 'dark' });
			});
		}
	}
});
