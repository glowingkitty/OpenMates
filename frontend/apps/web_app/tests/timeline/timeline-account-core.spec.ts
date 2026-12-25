/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=binds the encryption core and lists cards, no sound
/**
 * /dev/timeline opened directly binds the shared encryption core to the signed-in account. The
 * cards stay the same, nothing is logged as failed, and after signing out nothing is bound.
 */
export {};
import type { ConsoleMessage, Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();

const boundMarks = (page: Page): Promise<number> =>
	page.evaluate(() => performance.getEntriesByName('tl:core-bound').length);

/** The chats that stand on the timeline as cards. */
const cardIds = (page: Page): Promise<string[]> =>
	page.getByTestId('tl-scroll').evaluate((el: Element) =>
		[...new Set([...el.querySelectorAll('[data-card-id]')].map((card) => card.getAttribute('data-card-id') ?? ''))].sort()
	);

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	await expect(page.getByTestId('tl-timeline')).toHaveAttribute('data-ready', 'true', { timeout: 60_000 });
	await expect(page.getByTestId('tl-error')).toHaveCount(0);
}

// contract-test: tooling
test('timeline opened directly binds the encryption core to the account', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);

	const faults: string[] = [];
	page.on('pageerror', (error: Error) => faults.push(error.message.slice(0, 300)));
	page.on('console', (message: ConsoleMessage) => {
		if (message.type() === 'error' && message.text().startsWith('[timeline')) faults.push(message.text().slice(0, 300));
	});

	await test.step('the core is bound after a full page load', async () => {
		await openTimeline(page);
		await expect.poll(() => boundMarks(page), { timeout: 60_000 }).toBe(1);
	});

	await test.step('chats still load, the same after another page load', async () => {
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field')).toBeFocused();
		await page.keyboard.insertText(withMockMarker('What is the capital of Germany?', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect(page.locator('[data-testid="tl-card"][data-state="done"]').first()).toBeAttached({ timeout: 90_000 });
		await openTimeline(page);
		await expect.poll(() => boundMarks(page), { timeout: 60_000 }).toBe(1);
		await expect.poll(async () => (await cardIds(page)).length, { timeout: 30_000 }).toBeGreaterThan(0);
		const first = await cardIds(page);
		await openTimeline(page);
		await expect.poll(() => cardIds(page), { timeout: 60_000 }).toEqual(first);
		const path = testInfo.outputPath('bound.png');
		await page.screenshot({ path });
		await testInfo.attach('bound.png', { path, contentType: 'image/png' });
	});

	expect(faults).toEqual([]);

	await test.step('after signing out in the app nothing is bound', async () => {
		await page.goto('/');
		await page.getByTestId('profile-container').click();
		await page.getByRole('menuitem', { name: /logout|abmelden/i }).click();
		await expect(page.locator('[data-authenticated="true"]')).toHaveCount(0, { timeout: 15_000 });
		await page.goto('/dev/timeline?day=day');
		await expect(page.getByTestId('tl-signed-out')).toBeVisible({ timeout: 60_000 });
		expect(await boundMarks(page)).toBe(0);
	});
});
