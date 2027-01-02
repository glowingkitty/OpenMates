/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * Sending on an iPad and on a laptop, with the chat protocol that dev runs: a question typed on the
 * timeline starts a chat whose card stands under Now with title and the message, and a question typed in
 * that opened chat is sent and answered there. The phone has its own file, timeline-new-chat.spec.ts.
 */
import type { Page, TestInfo } from '@playwright/test';
import { picture } from './helpers/call-conversation';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');

const SPEC = 'timeline/timeline-send-wide.spec.ts';
const DEVICES = [
	{ name: 'ipad', size: { width: 820, height: 1180 } },
	{ name: 'laptop', size: { width: 1280, height: 800 } }
] as const;
const { email, password, otpKey } = getTestAccount();

async function type(page: Page, words: string): Promise<void> {
	await page.getByTestId('tl-type').click();
	await expect(page.getByTestId('tl-field')).toBeFocused();
	await page.keyboard.insertText(withMockMarker(words, 'chat_flow_capital'));
	await page.getByTestId('tl-send').click();
}

test.beforeAll(() => ensureIsolatedRecoveryEpoch(SPEC));

for (const device of DEVICES) {
	// contract-test: tooling
	test(`a question from the timeline and one in the opened chat are answered (${device.name})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(6 * 60_000);
		skipWithoutCredentials(test, email, password, otpKey);
		await page.setViewportSize(device.size);
		await loginToTestAccount(page);
		await installE2EServerContentOverrideGate(page, 'timeline-send-wide');
		await page.goto('/dev/timeline?day=day&theme=light');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });

		const ids = (): Promise<(string | null)[]> =>
			page.getByTestId('tl-card').evaluateAll((cards: Element[]) => cards.map((card) => card.getAttribute('data-card-id')));
		const before = await ids();
		let id = '';
		await type(page, 'What is the capital of Germany?');
		await expect
			.poll(async () => (id = (await ids()).find((one) => one && !before.includes(one)) ?? ''), {
				timeout: 30_000,
				message: 'the new chat is a card on the timeline'
			})
			.not.toBe('');

		const card = page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`);
		await expect(card).toHaveAttribute('data-state', 'done', { timeout: 90_000 });
		await expect(card, 'one card, no second one').toHaveCount(1);
		await expect(card, 'it stands under Now').toHaveAttribute('data-hero', 'true');
		await expect(card).toBeInViewport();
		await expect(card).toContainText('Capital of Germany');
		await expect(card.getByTestId('tl-card-pic').first()).toHaveAttribute('data-picture', 'drawn', { timeout: 45_000 });
		await expect(card.getByTestId('tl-card-pic').first(), 'the answer, as a message of OpenMates').toContainText('Berlin');
		await expect(card.getByTestId('tl-card-pic').first(), 'the title stands below the picture only').not.toContainText('Capital of Germany');
		await expect(card.getByTestId('tl-card-bubble'), 'the own message made room').toHaveCount(1);
		await expect(card.getByTestId('tl-card-bubble')).toHaveAttribute('data-from', 'openmates');
		await picture(page, testInfo, `send-${device.name}-1-card.png`);

		await card.click();
		await expect(page.getByTestId('tl-chat')).toBeVisible();
		await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1, { timeout: 60_000 });
		await type(page, 'And which river flows through it?');
		const asked = page.getByTestId('tl-msg-user');
		await expect(asked, 'sent into this chat, once').toHaveCount(2, { timeout: 60_000 });
		await expect(asked.last()).toContainText('And which river flows through it?');
		await expect(page.getByTestId('tl-msg-assistant'), 'and answered there').toHaveCount(2, { timeout: 90_000 });
		await expect(page.getByTestId('tl-msg-assistant').last()).toContainText('Berlin');
		await expect(asked).toHaveCount(2);
		await picture(page, testInfo, `send-${device.name}-2-chat.png`);
	});
}
