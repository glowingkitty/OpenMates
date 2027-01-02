/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens
/**
 * The way back from connecting an account on the main page: a signed-in person returns to
 * "/?oauth_handoff_id=...#settings/apps/<app>" (the provider said yes) or "/?oauth_error=...#settings/apps/<app>"
 * (the provider said no) and sees the result on that app's page, whether the page was opened fresh or
 * the address changed under an open page. The provider and the server's handoff are stood in for.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');

const { email, password, otpKey } = getTestAccount();
/** A stand-in that no service ever issued; the page must never store it in the clear. */
const STAND_IN = ['stand', 'in', 'value'].join('-');
const PENDING_KEY = 'openmates_connected_account_oauth_pending';

test.describe.configure({ retries: 0 });

/** The server's side of a successful return: one handoff to claim and a list that takes the new row. */
async function standInForTheServer(page: Page): Promise<{ saved: () => unknown }> {
	let row: unknown = null;
	await page.route('**/v1/connected-account-oauth/handoffs/handoff-test-1/claim', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				provider_id: 'figma',
				refresh_token_bundle: { provider: 'figma', refresh_token: STAND_IN, scopes: ['file_content:read'] },
				account_hint: { label: 'Design team', account_ref: 'design-team', provider_account_id: 'team@example.test', capabilities: ['read'], scopes: ['file_content:read'] },
				expires_at: Math.floor(Date.now() / 1000) + 300
			})
		})
	);
	await page.route('**/v1/connected-accounts', async (route) => {
		const request = route.request();
		if (request.method() === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ rows: row ? [row] : [] }) });
		if (request.method() === 'POST') {
			row = request.postDataJSON();
			return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: (row as { id: string }).id, sync_version: Date.now() }) });
		}
		return route.continue();
	});
	return { saved: () => row };
}

/** What the page left when the person pressed "connect" before leaving for the provider. */
async function pressedConnect(page: Page): Promise<void> {
	await page.evaluate(
		([key]) => localStorage.setItem(key, JSON.stringify({ mode: 'redirect', provider: 'figma', appId: 'design', returnPath: '/#settings/apps/design', startedAt: Date.now() })),
		[PENDING_KEY]
	);
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

for (const how of ['fresh', 'hash'] as const) {
	// contract-test: direct surface=gui.web assertions=connected-accounts.connection.private-reusable
	test(`timeline: the way back from the provider shows success (${how})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(5 * 60_000);
		skipWithoutCredentials(test, email, password, otpKey);
		await page.setViewportSize({ width: 390, height: 844 });
		const server = await standInForTheServer(page);
		await loginToTestAccount(page);
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-confirmed', 'true', { timeout: 90_000 });
		await pressedConnect(page);
		if (how === 'fresh') await page.goto('/?oauth_handoff_id=handoff-test-1#settings/apps/design', { waitUntil: 'domcontentloaded' });
		else await page.evaluate(() => { history.replaceState(null, '', '/?oauth_handoff_id=handoff-test-1'); location.hash = '#settings/apps/design'; });
		await expect(page.getByTestId('connected-account-oauth-success')).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('figma-connected-accounts-section')).toBeVisible();
		await expect.poll(() => server.saved(), { timeout: 30_000 }).not.toBeNull();
		expect(JSON.stringify(server.saved())).not.toContain(STAND_IN);
		await expect(page).not.toHaveURL(/oauth_handoff_id=/, { timeout: 15_000 });
		await picture(page, testInfo, `return-success-${how}`);
	});

	// contract-test: direct surface=gui.web assertions=connected-accounts.connection.private-reusable
	test(`timeline: the way back after a refusal says so (${how})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(5 * 60_000);
		skipWithoutCredentials(test, email, password, otpKey);
		await page.setViewportSize({ width: 390, height: 844 });
		const server = await standInForTheServer(page);
		await loginToTestAccount(page);
		await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-confirmed', 'true', { timeout: 90_000 });
		await pressedConnect(page);
		if (how === 'fresh') await page.goto('/?oauth_error=access_denied#settings/apps/design', { waitUntil: 'domcontentloaded' });
		else await page.evaluate(() => { history.replaceState(null, '', '/?oauth_error=access_denied'); location.hash = '#settings/apps/design'; });
		await expect(page.getByTestId('connected-account-oauth-error')).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('connected-account-oauth-success')).toHaveCount(0);
		expect(server.saved(), 'nothing is saved after a refusal').toBeNull();
		await expect(page).not.toHaveURL(/oauth_error=/, { timeout: 15_000 });
		await picture(page, testInfo, `return-refusal-${how}`);
	});
}
