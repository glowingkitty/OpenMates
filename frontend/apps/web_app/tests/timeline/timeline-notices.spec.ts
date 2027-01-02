/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=checks how notices look and when they show, not sound
/**
 * The notices of the timeline interface over the real page, with a real signed-in account: a
 * notice about a chat wears the picture and the project of that chat, both decrypted in this
 * browser, and none shows for a chat that is on the screen. The notices themselves are raised
 * through the entrance for tests; the deck's own behaviour is in components/timeline-notifications.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { createProject } = require('../helpers/project-quick-create');
const { naturalProjectName } = require('../helpers/project-names');
const { seedPictureAnswer } = require('./helpers/seed-picture-answer');

const { email, password, otpKey } = getTestAccount();
const SIZES = [
	['phone', { width: 390, height: 844 }],
	['ipad', { width: 820, height: 1045 }],
	['laptop', { width: 1280, height: 800 }]
] as const;
const PICTURE = path.resolve(__dirname, '../fixtures/golden_gate_bridge.jpg');
const TITLE = 'Bridge at sunset';

async function openTimeline(page: Page, theme: string): Promise<void> {
	await page.goto(`/dev/timeline?day=day&theme=${theme}`);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
}

async function notify(page: Page, notice: Record<string, unknown>): Promise<void> {
	await page.waitForFunction(() => sessionStorage.getItem('openmates_e2e_notification_stack_ready') === 'true');
	await page.evaluate((detail) => {
		window.dispatchEvent(new CustomEvent('openmates:e2e:add-notifications', { detail: { notifications: [detail] } }));
	}, notice);
}

const cardOf = (page: Page, id: string) => page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first();

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await page.evaluate(() => document.fonts.ready);
	// playwright-determinism: allow (the notice slides in for half a second; the picture is of the end)
	await page.waitForTimeout(900);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: tooling
test('timeline notices: picture and project of the real chat, none for a chat on the screen', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	page.setDefaultTimeout(30_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(SIZES[0][1]);
	await page.addInitScript(() => localStorage.setItem('openmates_event_sound_notice_shown', 'true'));
	await installE2EServerContentOverrideGate(page, 'timeline-notices');
	await loginToTestAccount(page);
	const project = naturalProjectName('Weekend trips');
	const projectId = await createProject(page, project);
	await openTimeline(page, 'light');
	let source = '';
	let chatId = '';

	await test.step('a chat with a picture, in a project', async () => {
		await page.getByTestId('tl-plus').click();
		await page.getByTestId('tl-plus-photo-input').setInputFiles(PICTURE);
		await expect(page.locator('[data-testid="tl-field"] img')).toBeVisible();
		await page.getByTestId('tl-field').focus();
		await page.keyboard.press('Control+End');
		await page.keyboard.insertText(withMockMarker('Which bridge is this?', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-field')).toBeHidden({ timeout: 120_000 });
		const ids = (): Promise<string[]> =>
			page.getByTestId('tl-card').evaluateAll((els: Element[]) => els.map((el) => el.getAttribute('data-card-id') ?? '').filter(Boolean));
		await expect.poll(async () => (await ids()).length, { timeout: 30_000 }).toBeGreaterThan(0);
		source = (await ids()).at(-1) ?? '';
		const helper = await page.context().newPage();
		chatId = await seedPictureAnswer(helper, source, TITLE, 'The Golden Gate Bridge in the evening light, seen from the south.');
		await helper.close();
		await openTimeline(page, 'light');
		await cardOf(page, chatId).click({ timeout: 60_000 });
		// Only the chat itself offers the move, not its result.
		await page.getByTestId('tl-open-chat').click();
		await page.getByTestId('tl-more').click();
		await page.getByTestId('tl-menu-move').click();
		await page.locator(`[data-testid="tl-move-project"][data-project-id="${projectId}"]`).click();
		await expect(page.getByTestId('tl-toast').first()).toContainText(project);
	});

	const front = page.locator('[data-testid="notification-stack-item"][data-stack-depth="0"]:not(.gone)');
	const about = { type: 'chat_message', chatId, chatTitle: TITLE, title: TITLE, message: 'The picture is ready.' };

	await test.step('no notice for a chat whose card is open or on the timeline', async () => {
		await notify(page, about);
		await notify(page, { type: 'info', title: 'Another one', message: 'This one shows.' });
		await expect(front).toContainText('Another one');
		await expect(page.getByTestId('chat-notification')).toHaveCount(0);
		await openTimeline(page, 'light');
		await expect(cardOf(page, chatId)).toBeInViewport({ timeout: 60_000 });
		await notify(page, about);
		await notify(page, { type: 'info', title: 'Another one', message: 'This one shows.' });
		await expect(front).toContainText('Another one');
		await expect(page.getByTestId('chat-notification')).toHaveCount(0);
	});

	for (const [device, size] of SIZES) {
		await test.step(`over the real page: ${device}`, async () => {
			await page.setViewportSize(size);
			for (const theme of ['light', 'dark']) {
				await openTimeline(page, theme);
				await notify(page, { type: 'error', title: 'Not sent', message: 'Your message is still here.', actionLabel: 'Try again', actionEventName: 'tl-test-again' });
				await expect(front).toContainText('Not sent');
				await shot(page, testInfo, `action-${device}-${theme}`);
				// A warning about credits, in front of it: both are there, and nothing wears the look of the current app.
				await notify(page, { type: 'warning', title: 'Not enough credits', message: 'Add credits to go on with this answer.' });
				await expect(front).toContainText('Not enough credits');
				await expect(page.getByTestId('tl-notice-count')).toHaveText('2');
				await expect(page.locator('.notification-stack'), "the current app's own stack").toHaveCount(0); // playwright-determinism: allow (the old stack shares its test id with the deck; only its class tells them apart)
				await shot(page, testInfo, `credits-${device}-${theme}`);
				await front.getByTestId('notification-dismiss').click();
				await expect(front).toContainText('Not sent');
				await front.getByTestId('notification-dismiss').click();
				await cardOf(page, source).click({ timeout: 60_000 });
				await expect(page.getByTestId('tl-card-screen')).toBeVisible();
				await notify(page, about);
				await expect(front).toContainText(TITLE);
				await expect(front.getByTestId('tl-card-pic'), 'the picture of the chat itself').toHaveAttribute('data-picture', 'image');
				await shot(page, testInfo, `chat-${device}-${theme}`);
			}
		});
	}

	await test.step('a tap opens the card of that chat', async () => {
		await front.getByTestId('tl-notice-open').click();
		await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chatId);
		await expect(page.getByTestId('notification-stack')).toHaveCount(0);
	});
});
