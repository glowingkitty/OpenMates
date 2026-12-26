/**
 * Settings on the timeline page, the app's page at "/". It opens from the profile picture and shows
 * a start page with rows and a search. A page below it is drawn in `tl-settings-page`, whose
 * `data-page` is the page's address. The rows inside a page are the app's own (`menu-item`).
 */
import type { Locator, Page } from '@playwright/test';
import { expect } from './cookie-audit';

/** The open page of Settings. Rows and texts of a page are looked for inside it. */
const SETTINGS_PAGE = '[data-testid="tl-settings-page"]';
/** Pages below each other that back has to close at most. */
const DEEPEST = 8;

/**
 * The app at "/" is the timeline, not another page: its stage, its login or its first screen.
 * `tl-frame` is no proof, it is the drawing shown only until the sign-in is checked.
 */
async function expectTimelineShell(page: Page): Promise<void> {
	// An account without chats sees the first screen; the empty stage behind it is there, but not visible.
	const shell = page.locator('[data-testid="tl-stage"]:visible, [data-testid="tl-signed-out"]:visible, [data-testid="tl-first"]:visible');
	await expect(shell.first()).toBeVisible({ timeout: 30000 });
}

/** Opens the start page of Settings with the profile picture, as a person does. */
async function openTimelineSettings(page: Page): Promise<void> {
	await expectTimelineShell(page);
	const profile = page.getByTestId('tl-profile');
	await expect(profile).toBeVisible({ timeout: 30000 });
	await profile.click();
	await expect(page.getByTestId('tl-set-search')).toBeVisible({ timeout: 15000 });
}

/** The open page has this address and is really drawn, not refused or missing. */
async function expectSettingsPage(page: Page, route: string, timeout = 15000): Promise<Locator> {
	const open = page.locator(SETTINGS_PAGE);
	await expect(open).toHaveAttribute('data-page', route, { timeout });
	await expect(page.getByTestId('tl-settings-leaf-none')).toHaveCount(0);
	return open;
}

/** Settings, then the credits row: the way to Billing. */
async function openBilling(page: Page): Promise<Locator> {
	await openTimelineSettings(page);
	const credits = page.getByTestId('tl-set-credits');
	await expect(credits).toBeVisible({ timeout: 20000 });
	await credits.click();
	const billing = await expectSettingsPage(page, 'billing');
	await expect(billing.locator('[data-testid="menu-item"][role="menuitem"]').first()).toBeVisible({ timeout: 15000 });
	return billing;
}

/** Settings, then its search: the way to a page that has no row on the start page. */
async function openSettingsBySearch(page: Page, words: string, title: RegExp, route: string): Promise<Locator> {
	await openTimelineSettings(page);
	await page.getByTestId('tl-set-search').fill(words);
	const hit = page.getByTestId('tl-set-hit').filter({ hasText: title }).first();
	await expect(hit).toBeVisible({ timeout: 15000 });
	await hit.click();
	return expectSettingsPage(page, route);
}

/** Opens a page of Settings by its address, as a link to it does. The page is loaded anew. */
async function openSettingsByAddress(page: Page, route: string): Promise<Locator> {
	const address = new URL('/', page.url());
	address.searchParams.set('view', 'settings');
	address.searchParams.set('set', route);
	await page.goto(address.toString(), { waitUntil: 'domcontentloaded' });
	await expectTimelineShell(page);
	return expectSettingsPage(page, route, 60000);
}

/** Goes back until Settings is left. */
async function closeTimelineSettings(page: Page): Promise<void> {
	const settings = page.getByTestId('tl-settings');
	for (let step = 0; step < DEEPEST && (await settings.isVisible()); step++) {
		const before = await page.locator(SETTINGS_PAGE).getAttribute('data-page', { timeout: 1000 }).catch(() => null);
		try {
			await page.getByTestId('tl-back').click({ timeout: 10000 });
		} catch (error) {
			// Some pages close Settings themselves, for example "Done" after a purchase; its button is gone then.
			if (await settings.isVisible()) throw error;
			break;
		}
		await expect
			.poll(async () => {
				if (!(await settings.isVisible())) return true;
				const now = await page.locator(SETTINGS_PAGE).getAttribute('data-page', { timeout: 1000 }).catch(() => null);
				return now !== before;
			}, { timeout: 10000 })
			.toBe(true);
	}
	await expect(settings).not.toBeVisible({ timeout: 5000 });
}

export {
	SETTINGS_PAGE,
	expectTimelineShell,
	openTimelineSettings,
	expectSettingsPage,
	openBilling,
	openSettingsBySearch,
	openSettingsByAddress,
	closeTimelineSettings
};
