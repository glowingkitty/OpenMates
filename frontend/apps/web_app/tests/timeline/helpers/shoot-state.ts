/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/** Opens /dev/timeline by direct link and attaches one picture per theme for a design state. */
import type { Page } from '@playwright/test';

const { test, expect } = require('../../helpers/cookie-audit');

const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };

export async function openTimeline(page: Page, query: string, testId: string): Promise<void> {
	await page.goto(`${process.env.PLAYWRIGHT_TEST_BASE_URL || ''}/dev/timeline?${query}`);
	await expect(page.getByTestId(testId).first()).toBeVisible({ timeout: 60_000 });
}

/** The app's own notifications (a finished run, a reply) lie over the screen; close them like a user would. */
async function closeNotifications(page: Page): Promise<void> {
	const dismiss = page.getByTestId('notification-dismiss');
	for (let i = 0; i < 5 && (await dismiss.count()) > 0; i++) {
		await dismiss.first().click({ timeout: 5_000 });
		await page.waitForTimeout(400);
	}
}

export async function attachShot(page: Page, name: string): Promise<void> {
	await page.evaluate(() => document.fonts.ready);
	await page.waitForTimeout(900);
	await closeNotifications(page);
	await test.info().attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

/** `state` is the design picture's name (`L_` = laptop); `ready` proves the real data is drawn first. */
export async function shootState(page: Page, state: string, query: string, testId: string, ready: () => Promise<void>): Promise<void> {
	await page.setViewportSize(state.startsWith('L_') ? LAPTOP : PHONE);
	for (const theme of ['light', 'dark']) {
		await openTimeline(page, `${query}&theme=${theme}`, testId);
		await ready();
		await attachShot(page, `${state}-${theme}`);
		const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
		expect.soft(overflow, `${state} ${theme} must not scroll sideways`).toBeLessThanOrEqual(0);
	}
}
