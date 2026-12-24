/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed chat only, no sound is played or recorded
/**
 * The opened card of the timeline interface with a real signed-in account and the real stack
 * (answers come from the committed reply fixtures): start a chat by typing, open its card,
 * read the chat, send a follow-up, send a picture, answer a question on the question screen,
 * step to the next card. Every state is also captured on phone and laptop, light and dark,
 * for the comparison with docs/design-concepts/timeline-2026-12/screens/.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };
const PICTURE = path.resolve(__dirname, '../fixtures/golden_gate_bridge.jpg');

/** One capture per device and theme; the theme follows the browser's setting like the app's. */
async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	const root = page.getByTestId('tl-ready');
	for (const [device, size] of [
		['phone', PHONE],
		['laptop', LAPTOP]
	] as const) {
		await page.setViewportSize(size);
		for (const dark of [false, true]) {
			await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
			await expect.poll(() => root.evaluate((el: Element) => el.classList.contains('dark'))).toBe(dark);
			// Finite animations only: the glow and other endless ones never finish.
			await page.waitForFunction(() =>
				document
					.getAnimations()
					.every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity)
			);
			await testInfo.attach(`${name}-${device}-${dark ? 'dark' : 'light'}.png`, {
				body: await page.screenshot({ type: 'png' }),
				contentType: 'image/png'
			});
		}
	}
	await page.emulateMedia({ colorScheme: 'light' });
}

async function type(page: Page, words: string): Promise<void> {
	if (!(await page.getByTestId('tl-field').isVisible())) await page.getByTestId('tl-type').click();
	await expect(page.getByTestId('tl-field')).toBeFocused();
	await page.keyboard.insertText(words);
}

/** The newest message is not cut off by the text field or the buttons below the chat. */
async function expectLastMessageWhole(page: Page): Promise<void> {
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const last = [...document.querySelectorAll('[data-testid="tl-msg-user"], [data-testid="tl-msg-assistant"]')].at(-1);
					const bar = document.querySelector('[data-testid="tl-composer"], [data-testid="tl-type"]');
					if (!last || !bar) return null;
					const chat = document.querySelector('[data-testid="tl-chat"]')?.getBoundingClientRect();
					const limit = Math.min(bar.getBoundingClientRect().top, chat?.bottom ?? 0);
					return last.getBoundingClientRect().bottom <= limit + 1;
				}),
			{ message: 'the newest message ends above the input bar' }
		)
		.toBe(true);
}

/** Starts a chat from the timeline and opens its card. */
async function startChat(page: Page, words: string): Promise<string> {
	const ids = (): Promise<(string | null)[]> =>
		page
			.getByTestId('tl-card')
			.evaluateAll((els: Element[]) => els.map((el) => el.getAttribute('data-card-id')));
	const before = await ids();
	await type(page, words);
	await page.getByTestId('tl-send').click();
	await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 30_000 });
	let id = '';
	await expect
		.poll(async () => (id = (await ids()).find((x) => x && !before.includes(x)) ?? ''), {
			timeout: 30_000,
			message: 'the new chat is a card on the timeline'
		})
		.not.toBe('');
	await page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first().click();
	await expect(page.getByTestId('tl-card-screen')).toBeVisible();
	return id;
}

// contract-test: tooling
test('timeline card: open, read, follow up, attach, answer a question', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	page.on('pageerror', (error: Error) => pageErrors.push(error.message.slice(0, 300)));
	page.on('console', (message: { type(): string; text(): string }) => {
		if (message.type() === 'error') console.log(`[browser] ${message.text().slice(0, 300)}`);
	});

	await page.setViewportSize(LAPTOP);
	await page.emulateMedia({ colorScheme: 'light' });
	await loginToTestAccount(page);
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

	let capital = '';
	await test.step('typing starts a chat; its card opens with the answer', async () => {
		capital = await startChat(page, withMockMarker('What is the capital of Germany?', 'chat_flow_capital'));
		await expect(page.getByTestId('tl-result')).toContainText('Berlin', { timeout: 90_000 });
		await capture(page, testInfo, 'result-words');
	});

	await test.step('the answer is stored: it is still there after a reload', async () => {
		await page.setViewportSize(LAPTOP);
		await page.reload();
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		if (!(await page.getByTestId('tl-card-screen').isVisible())) {
			await page.locator(`[data-testid="tl-card"][data-card-id="${capital}"]`).first().click();
		}
		await expect(page.getByTestId('tl-result')).toContainText('Berlin', { timeout: 30_000 });
	});

	await test.step('answers stay readable when only the timeline is dark, as in the evening', async () => {
		await page.goto(`/dev/timeline?card=${capital}&mode=chat&theme=dark`);
		const words = page.getByTestId('tl-msg-assistant').getByText('Berlin').first();
		await expect(words).toBeVisible({ timeout: 60_000 });
		await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'dark');
		const brightness = await page
			.getByTestId('tl-msg-assistant')
			.locator('p')
			.first()
			.evaluate((el: Element) => {
				const [r, g, b] = (getComputedStyle(el).color.match(/[\d.]+/g) ?? []).map(Number);
				return (r + g + b) / 3;
			});
		expect(brightness, 'light words on the dark background').toBeGreaterThan(180);
		await page.goto(`/dev/timeline?card=${capital}`);
		await expect(page.getByTestId('tl-result')).toContainText('Berlin', { timeout: 60_000 });
	});

	await test.step('the chat shows both sides and takes a follow-up', async () => {
		await page.setViewportSize(LAPTOP);
		await page.getByTestId('tl-open-chat').click();
		await expect(page.getByTestId('tl-chat')).toBeVisible();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(1);
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1);
		await type(page, withMockMarker('And of Japan?', 'follow_up_suggestions'));
		await expectLastMessageWhole(page);
		await capture(page, testInfo, 'typing-in-chat');
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(2, { timeout: 30_000 });
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(2, { timeout: 90_000 });
		await expect(page.getByTestId('tl-field')).toBeHidden();
		await expectLastMessageWhole(page);
		await capture(page, testInfo, 'chat');
		// The captures changed the window size several times; the newest words stay in view.
		await expectLastMessageWhole(page);
	});

	await test.step('sharing makes an encrypted link and can be stopped', async () => {
		await page.setViewportSize(LAPTOP);
		await expect(page.getByTestId('tl-msg-share'), 'the newest answer can be shared').toHaveCount(1);
		await page.getByTestId('tl-more').click();
		const menuBox = await page.getByTestId('tl-card-menu').boundingBox();
		expect(menuBox?.x ?? 0, 'the menu opens under its button on the right').toBeGreaterThan(LAPTOP.width / 2);
		await capture(page, testInfo, 'chat-menu');
		await page.getByTestId('tl-menu-share').click();
		const sheet = page.getByTestId('tl-share-sheet');
		await expect(sheet).toBeVisible();
		await capture(page, testInfo, 'share');
		await sheet.getByTestId('share-generate-link').click();
		await expect(sheet.getByTestId('share-copy-link')).toBeVisible({ timeout: 30_000 });
		await sheet.getByTestId('chat-settings-share-show-url').click();
		await expect(sheet.getByTestId('chat-settings-share-url')).toContainText('#');
		await sheet.getByTestId('chat-settings-share-stop').click();
		await expect(sheet.getByTestId('share-generate-link')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(sheet).toBeHidden();
		await expect(page.getByTestId('tl-chat'), 'Escape closes only the sheet').toBeVisible();
	});

	await test.step('a picture is sent with the words, through the encrypted upload', async () => {
		await page.setViewportSize(LAPTOP);
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field'), 'sent words do not come back').toHaveText('');
		await page.getByTestId('tl-model').click();
		await expect(page.getByTestId('tl-model-menu')).toBeVisible();
		await capture(page, testInfo, 'model-menu');
		await page.getByTestId('tl-model').click();
		await page.getByTestId('tl-field-plus').click();
		await expect(page.getByTestId('tl-plus-menu')).toBeVisible();
		const photo = page.getByTestId('tl-plus-photo');
		const [entry, icon] = await Promise.all([photo.boundingBox(), photo.locator('span').boundingBox()]);
		expect((entry?.height ?? 0) - (icon?.height ?? 0), 'the label stands under its icon').toBeGreaterThan(15);
		await capture(page, testInfo, 'plus-menu');
		await page.getByTestId('tl-plus-menu').locator('input[type="file"]').first().setInputFiles(PICTURE);
		await expect(page.locator('[data-testid="tl-field"] img')).toBeVisible();
		await page.getByTestId('tl-field').focus();
		await page.keyboard.press('Control+End');
		await type(page, withMockMarker('What is on this picture?', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(3, { timeout: 120_000 });
		await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 60_000 });
		await capture(page, testInfo, 'chat-picture');
	});

	await test.step('back leads to the result, then to the timeline', async () => {
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-chat')).toBeHidden();
		await expect(page.getByTestId('tl-result')).toBeVisible();
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toBeHidden();
	});

	await test.step('a question fills the screen and a choice answers it', async () => {
		await page.setViewportSize(LAPTOP);
		await startChat(page, withMockMarker('Quiz me on Python slicing', 'interactive_questions_quiz'));
		await expect(page.getByTestId('tl-question')).toBeVisible({ timeout: 90_000 });
		await capture(page, testInfo, 'question');
		await page.getByTestId('tl-choice').first().click();
		await expect(page.getByTestId('tl-chat')).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(2, { timeout: 30_000 });
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toBeHidden();
	});

	await test.step('the side arrows step to the neighbouring card', async () => {
		await page.setViewportSize(LAPTOP);
		await page.getByTestId('tl-card').last().click();
		const screen = page.getByTestId('tl-card-screen');
		await expect(screen).toBeVisible();
		const first = (await screen.getAttribute('data-card-id')) ?? '';
		const arrow = page.locator('[data-testid="tl-step-prev"], [data-testid="tl-step-next"]').first();
		await arrow.click();
		await expect(screen).not.toHaveAttribute('data-card-id', first);
	});

	await test.step('a chat opened while it is being answered says so', async () => {
		// Leaving the card and coming back: the start of the answer was announced before.
		await page.goto('/dev/timeline');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		// This prepared answer waits 15 seconds before its first word.
		const id = await startChat(page, withMockMarker('Plan a quiet weekend by the sea', 'chat_interrupt_followup'));
		await page.getByTestId('tl-open-chat').click();
		const working = page.getByTestId('tl-chat-working');
		await expect(working).toBeVisible({ timeout: 10_000 });
		await page.getByTestId('tl-back').click();
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toBeHidden();
		await page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first().click();
		await page.getByTestId('tl-open-chat').click();
		await expect(page.getByTestId('tl-msg-assistant'), 'still before the first word').toHaveCount(0);
		await expect(working).toBeVisible({ timeout: 5_000 });
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1, { timeout: 90_000 });
		await expect(working, 'the line goes when the answer is complete').toBeHidden({ timeout: 60_000 });
	});

	await test.step('the opened address can show the menus', async () => {
		await page.goto(`/dev/timeline?card=${capital}&more=1`);
		await expect(page.getByTestId('tl-card-menu')).toBeVisible({ timeout: 60_000 });
		await capture(page, testInfo, 'result-menu');
		await page.goto('/dev/timeline?plus=1');
		await expect(page.getByTestId('tl-plus-menu')).toBeVisible({ timeout: 60_000 });
		await page.goto('/dev/timeline?models=1');
		await expect(page.getByTestId('tl-model-menu')).toBeVisible({ timeout: 60_000 });
	});

	expect(pageErrors).toEqual([]);
});
