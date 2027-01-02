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

/** Looks at every drawn picture from the first moment on: what only an account has, and where the buttons stand. */
async function watchForAccount(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const seen = new Set<string>();
		const places: Record<string, Set<string>> = { profile: new Set(), type: new Set(), mic: new Set(), plus: new Set() };
		Object.assign(window, { seenOfAccount: seen, buttonPlaces: places });
		const look = (): void => {
			for (const part of ['.pull', '.rail', '.names button', '[data-testid="tl-menu"]', '[data-testid="tl-frame-menu"]'])
				for (const el of document.querySelectorAll(`.tl-root ${part}`)) if (el.checkVisibility({ visibilityProperty: true })) seen.add(part);
			for (const [part, all] of Object.entries(places))
				for (const el of document.querySelectorAll(`[data-testid="tl-frame-${part}"], [data-testid="tl-${part}"]`)) {
					const { x, y, width } = el.getBoundingClientRect();
					if (width) all.add([x, y].map((n) => Math.round(n)).join(' '));
				}
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	});
}
async function expectNothingOfAnAccount(page: Page): Promise<void> {
	const seen = await page.evaluate(() => [...(window as unknown as { seenOfAccount: Set<string> }).seenOfAccount]);
	expect(seen, 'nothing of an account showed, not even for a moment').toEqual([]);
	const places = await page.evaluate(() => Object.entries((window as unknown as { buttonPlaces: Record<string, Set<string>> }).buttonPlaces).map(([part, all]) => [part, ...all]));
	for (const [part, ...all] of places) expect(all, `${part} stood in one place from the first drawing on`).toHaveLength(1);
}

// contract-test: tooling
test('timeline: the first screen stands as corrected on every size', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	await playServer(page, { free: true, asked: [] });
	await watchForAccount(page);
	for (const theme of ['light', 'dark']) {
		for (const [name, width, height] of SIZES) {
			await test.step(`${name}, ${theme}`, async () => {
				await page.setViewportSize({ width, height });
				await page.goto(`/dev/timeline?day=day&theme=${theme}`);
				await expect(page.getByTestId('tl-first')).toContainText('Ask me anything', { timeout: 90_000 });
				await expect(page.getByTestId('tl-first-name').locator('img')).toBeVisible();
				await testInfo.attach(`look-${name}-${theme}.png`, { body: await page.screenshot(), contentType: 'image/png' });
				await expectNothingOfAnAccount(page);
				await expectLook(page, { guest: true, dark: theme === 'dark' });
			});
		}
	}
});
