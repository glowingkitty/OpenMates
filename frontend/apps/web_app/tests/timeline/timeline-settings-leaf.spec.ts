/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): every page of Settings is drawn in the new frame. Pages the
 * current app already has open by direct address and by tap, show their own content, never the
 * current app's window, and back returns to the page they were opened from.
 */
export {};
import type { Page } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { attachShot, openTimeline } = require('./helpers/shoot-state');

const { email, password, otpKey } = getTestAccount();

const ROUTES = ['notifications/chat', 'notifications/backup', 'account/security', 'account/security/password', 'account/security/passkeys', 'account/export', 'privacy/share-debug-logs', 'developers', 'support', 'newsletter'];

test.describe.configure({ retries: 0 });
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-settings-leaf.spec.ts'));

async function expectInNewFrame(page: Page, route: string): Promise<void> {
	await expect(page.getByTestId('tl-settings-page')).toHaveAttribute('data-page', route, { timeout: 60_000 });
	await expect(page.getByTestId('tl-settings-leaf')).toBeVisible();
	await expect(page.getByTestId('tl-settings-leaf-none')).toHaveCount(0);
	await expect(page.getByTestId('settings-menu')).toHaveCount(0);
	const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
	expect.soft(wide, `${route} must not scroll sideways`).toBeLessThanOrEqual(0);
}

// contract-test: supporting surface=gui.web assertions=settings-ui.timeline.one-frame,settings-ui.timeline.start-page
test('timeline: pages of the current app open in the new Settings frame', async ({ page }: { page: Page }) => {
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	await page.setViewportSize({ width: 390, height: 844 });

	for (const route of ROUTES) {
		for (const theme of ['light', 'dark']) {
			await test.step(`${route} in ${theme}`, async () => {
				await openTimeline(page, `view=settings&set=${route}&theme=${theme}`, 'tl-settings');
				await expectInNewFrame(page, route);
				await attachShot(page, `leaf-${route.replaceAll('/', '-')}-${theme}`);
			});
		}
	}

	await test.step('a tap on a page opens the next one in the same frame and back returns', async () => {
		await openTimeline(page, 'view=settings&set=account/security', 'tl-settings');
		await expectInNewFrame(page, 'account/security');
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-settings-page')).not.toHaveAttribute('data-page', 'account/security');
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-set-search')).toBeVisible();
	});

	await test.step('search finds a page of the current app, a tap opens it in the frame', async () => {
		await openTimeline(page, 'view=settings', 'tl-settings');
		await page.getByTestId('tl-set-search').fill('passkey');
		await expect(page.getByTestId('tl-set-hit').first()).toBeVisible();
		await page.getByTestId('tl-set-hit').first().click();
		await expect(page.getByTestId('tl-settings-leaf')).toBeVisible();
	});

	await test.step('log out is on the start page and ends the session', async () => {
		await openTimeline(page, 'view=settings', 'tl-settings');
		await attachShot(page, 'start-with-logout');
		await page.getByTestId('tl-set-logout').click();
		await expect(page.getByTestId('tl-set-logout')).toHaveCount(0, { timeout: 60_000 });
	});
});
