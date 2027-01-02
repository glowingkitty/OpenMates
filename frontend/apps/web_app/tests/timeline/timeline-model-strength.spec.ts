/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * Wherever a model is chosen, its strength bars are visible (owner, 26 Dec 2026): in the full list
 * with the flag of the country of its server, on the button beside the field once it is chosen, and
 * in Settings / AI at a default model. Real account, real catalog, nothing is sent.
 */
export {};
import type { Page, Response, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { openTimeline } = require('./helpers/shoot-state');
const { settled } = require('./helpers/settled');

const { email, password, otpKey } = getTestAccount();
const MODEL = { name: 'Claude Haiku 5.5' };
const DEFAULT = { name: 'Mistral Small 4' };
const PHONE = { width: 390, height: 844 };
const SIZES = [['phone', PHONE], ['tablet', { width: 820, height: 1180 }], ['laptop', { width: 1280, height: 800 }]] as const;

async function look(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	for (const [device, size] of SIZES) {
		await page.setViewportSize(size);
		for (const colorScheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme });
			await settled(page);
			await testInfo.attach(`${name}-${device}-${colorScheme}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		}
	}
	await page.setViewportSize(PHONE);
}

/** Chooses the default for simple questions in the current app; undefined is Auto. */
async function setDefault(page: Page, name?: string): Promise<void> {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto(`${process.env.PLAYWRIGHT_TEST_BASE_URL || ''}/#settings/ai`);
	await page.getByTestId('ai-tier-row-simple-modify-button').click({ timeout: 60_000 });
	const catalog = page.getByTestId('ai-tier-provider-catalog');
	await expect(catalog).toBeVisible({ timeout: 30_000 });
	const saved = page.waitForResponse((r: Response) => new URL(r.url()).pathname === '/v1/settings/ai-model-defaults' && r.request().method() === 'POST', { timeout: 60_000 });
	if (name) {
		await catalog.getByTestId('ai-provider-family-card').filter({ hasText: /Mistral/i }).click();
		const option = page.getByTestId('ai-model-option-exact').filter({ hasText: name });
		const older = page.getByTestId('ai-tier-show-old-models');
		await expect(option.or(older).first()).toBeVisible({ timeout: 30_000 });
		if (!(await option.isVisible())) await older.click();
		await option.getByTestId('ai-model-option-exact-toggle').click();
	} else {
		const auto = page.getByTestId('ai-model-option-auto');
		// Before the saved choice is loaded the page still shows Auto, and a tap then changes nothing.
		await expect(auto.getByRole('checkbox', { includeHidden: true })).not.toBeChecked({ timeout: 30_000 });
		await auto.getByTestId('ai-model-option-auto-toggle').click();
	}
	expect((await saved).ok()).toBe(true);
	await page.setViewportSize(PHONE);
}

// contract-test: direct surface=gui.web assertions=ai-model-routing.catalog.capability-recommendation-variants
test('timeline: a model shows its strength wherever it is chosen', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(PHONE);
	await loginToTestAccount(page);
	const strength = page.getByTestId('tl-model-strength');

	await test.step('in the list, with a flag', async () => {
		await openTimeline(page, 'view=timeline&day=day', 'tl-ready');
		await page.getByTestId('tl-type').click();
		await expect(strength, 'Auto has no model').toHaveCount(0);
		await page.getByTestId('tl-model').click();
		await page.getByTestId('tl-model-chosen').click();
		const items = page.getByTestId('tl-model-item');
		await expect(items.first()).toBeVisible();
		const count = await items.count();
		expect(count).toBeGreaterThan(3);
		await expect(strength).toHaveCount(count);
		for (const mark of await strength.all()) {
			expect(['low', 'medium', 'high', 'max']).toContain(await mark.getAttribute('data-level'));
			expect(await mark.getAttribute('aria-label')).not.toMatch(/^$|settings\./);
		}
		await expect(items.filter({ hasText: MODEL.name }).getByTestId('tl-model-flag')).toHaveText(/\p{RI}{2}/u);
		await look(page, testInfo, 'model-list');
		await items.filter({ hasText: MODEL.name }).click();
	});

	await test.step('on the button beside the field', async () => {
		const button = page.getByTestId('tl-model');
		// A small phone has no room for the whole name: the logo says whose it is, the button which one.
		await expect(button).toContainText(MODEL.name.replace(/^\S+ /, ''));
		await expect(button.getByTitle(MODEL.name)).toBeVisible();
		await expect.poll(() => button.getByTitle(MODEL.name).evaluate((el: HTMLElement) => el.scrollWidth - el.clientWidth), 'nothing of it is cut').toBe(0);
		await page.setViewportSize({ width: 1280, height: 800 });
		await expect(button).toContainText(MODEL.name);
		await page.setViewportSize(PHONE);
		await expect(button).not.toContainText(MODEL.name);
		await expect(button.getByTestId('tl-model-strength')).toBeVisible();
		await look(page, testInfo, 'model-chosen');
	});

	await test.step('at a default model in the settings', async () => {
		await setDefault(page, DEFAULT.name);
		await openTimeline(page, 'view=settings&set=ai&day=day', 'tl-settings');
		const simple = page.getByTestId('tl-set-tier-simple');
		await expect(simple).toContainText(DEFAULT.name);
		await expect(simple.getByTestId('tl-model-strength')).toBeVisible();
		await expect(strength, 'only where a model is set').toHaveCount(1);
		await look(page, testInfo, 'default-model');
		await setDefault(page);
	});
});
