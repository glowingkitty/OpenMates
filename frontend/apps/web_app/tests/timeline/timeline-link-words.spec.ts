/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
/**
 * A link of the documentation opens the timeline with the beginning of a message in the field
 * (owner, 26 Dec 2026): it is only text, it is never sent by itself, it never takes the place of the
 * person's own words, and the microphone starts a normal call instead. Real signed-in account.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test: auditedTest, expect } = require('../helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('../helpers/proof-audio');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs() }, permissions: ['microphone'] });

const { email, password, otpKey } = getTestAccount();
const WORDS = 'Make a picture of ';
const HOSTILE = ['<img src=x onerror="window.hurt=1">', '@best-model:fast hello', '/help', '```json {"type":"mail-email"}```', 'https://example.org', 'one\ntwo', 'a'.repeat(201)];
const SIZES = [['phone', { width: 390, height: 844 }], ['tablet', { width: 820, height: 1180 }], ['laptop', { width: 1280, height: 800 }]] as const;
const hashOf = (words: string): string => `#new-message=${encodeURIComponent(words)}`;

// contract-test: direct surface=gui.web assertions=message-input.drafts.from-link
test('timeline: a link brings the beginning of a message, and only that', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(SIZES[0][1]);
	await loginToTestAccount(page);
	const field = page.getByTestId('tl-field');
	const hint = page.getByTestId('tl-link-hint');
	const follow = (words: string): Promise<void> => page.evaluate((hash) => void (location.hash = hash), hashOf(words));
	const empty = async (): Promise<void> => {
		await field.fill('');
		await page.getByTestId('tl-field-close').click();
		await expect(page.getByTestId('tl-bar')).toBeVisible();
	};

	await test.step('opened by the address: the words stand there with the caret behind them', async () => {
		await page.goto(`/dev/timeline?day=day${hashOf(WORDS)}`);
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		await expect(hint).toHaveText('Finish the sentence, or tap the microphone and say it.', { timeout: 30_000 });
		await expect(field).toHaveText(WORDS, { useInnerText: true });
		await expect(field).toBeFocused();
		expect(new URL(page.url()).hash, 'a reload does not bring them back').toBe('');
		for (const [device, size] of SIZES) {
			await page.setViewportSize(size);
			for (const colorScheme of ['light', 'dark'] as const) {
				await page.emulateMedia({ colorScheme });
				await settled(page);
				await testInfo.attach(`link-words-${device}-${colorScheme}.png`, { body: await page.screenshot(), contentType: 'image/png' });
			}
		}
		await page.setViewportSize(SIZES[0][1]);
		await page.keyboard.type('a red boat');
		await expect(field).toHaveText('Make a picture of a red boat', { useInnerText: true });
		await expect(hint, 'the words are their own now').toHaveCount(0);
	});

	await test.step('the own words stay when another link is followed', async () => {
		await follow('Plan a trip to ');
		await expect.poll(() => new URL(page.url()).hash).toBe('');
		await expect(field).toHaveText('Make a picture of a red boat', { useInnerText: true });
		await expect(hint).toHaveCount(0);
		await expect(page.getByTestId('tl-msg-user'), 'nothing was sent').toHaveCount(0);
		await empty();
	});

	await test.step('words with anything but a plain sentence are not taken', async () => {
		for (const words of HOSTILE) {
			await follow(words);
			await expect.poll(() => new URL(page.url()).hash).toBe('');
			await expect(field).toBeVisible();
			await expect(field).toHaveText('');
			await expect(hint).toHaveCount(0);
			await page.getByTestId('tl-field-close').click();
		}
		expect(await page.evaluate(() => 'hurt' in window)).toBe(false);
	});

	await test.step('the microphone starts a call and the words of the link are gone', async () => {
		await follow(WORDS);
		await expect(hint).toBeVisible();
		await page.getByTestId('tl-dictate').click();
		await expect(page.getByTestId('tl-call-bar')).toBeVisible({ timeout: 60_000 });
		await page.getByTestId('tl-call-end').click();
		await expect(page.getByTestId('tl-bar')).toBeVisible({ timeout: 30_000 });
		await page.getByTestId('tl-type').click();
		await expect(field).toHaveText('');
		await expect(hint).toHaveCount(0);
	});
});
