/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * A brand new chat started from the timeline: the typed question is sent, and its card shows it as
 * the person's message in a bubble. The answer arrives, and the card carries the chat's title. An
 * answer of plain words is no picture, so the bubble stays, on the next visit too. One place for the whole way of a new chat: checks of
 * sending, of the opened chat and of the card's place belong here too.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');

const { email, password, otpKey } = getTestAccount();
const SCREENS = [
	['phone', { width: 390, height: 844 }],
	['ipad', { width: 820, height: 1180 }],
	['laptop', { width: 1280, height: 800 }]
] as const;
const QUESTION = 'What is the capital of Germany?';

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
}

const cardIds = (page: Page): Promise<(string | null)[]> =>
	page.getByTestId('tl-card').evaluateAll((cards: Element[]) => cards.map((card) => card.getAttribute('data-card-id')));

/** Types a question on the timeline and sends it; returns the id of the new card. */
async function startChat(page: Page, words: string): Promise<string> {
	const before = await cardIds(page);
	await page.getByTestId('tl-type').click();
	await expect(page.getByTestId('tl-field')).toBeFocused();
	await page.keyboard.insertText(words);
	await page.getByTestId('tl-send').click();
	let started = '';
	await expect
		.poll(async () => (started = (await cardIds(page)).find((id) => id && !before.includes(id)) ?? ''), {
			timeout: 30_000,
			message: 'the new chat is a card on the timeline'
		})
		.not.toBe('');
	return started;
}

for (const [screen, size] of SCREENS) {
	// contract-test: tooling
	test(`timeline: a new chat gets its answer, and its card has a title and a picture (${screen})`, async (
		{ page }: { page: Page },
		testInfo: TestInfo
	) => {
		test.setTimeout(6 * 60_000);
		skipWithoutCredentials(test, email, password, otpKey);
		await page.setViewportSize(size);
		await loginToTestAccount(page);
		// Without it the question goes out with no recorded answer.
		await installE2EServerContentOverrideGate(page, 'timeline-new-chat');
		await openTimeline(page);

		const id = await startChat(page, withMockMarker(QUESTION, 'chat_flow_capital', 'slow'));
		const card = page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first();
		const picture = card.getByTestId('tl-card-pic').first();
		await expect(card, 'the chat just started stands under Now').toHaveAttribute('data-hero', 'true');
		const expectBubble = async (when: string): Promise<void> => {
			await expect(picture, when).toHaveAttribute('data-picture', 'message', { timeout: 45_000 });
			await expect(picture.getByTestId('tl-card-bubble'), `one bubble: ${when}`).toHaveCount(1);
			await expect(picture, `the person's own message: ${when}`).toContainText(QUESTION);
			await expect(picture, `the answer is not shown as a message: ${when}`).not.toContainText('Berlin');
		};
		const expectWhole = async (when: string): Promise<void> => {
			await expect(card, when).toHaveAttribute('data-state', 'done', { timeout: 90_000 });
			if (when === 'after the answer') {
				await expect(card, 'the newest chat stands under Now').toHaveAttribute('data-hero', 'true');
				await expect(card, 'and is on the screen without scrolling').toBeInViewport();
			}
			await expect(page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`), `one card only: ${when}`).toHaveCount(1);
			await expect(card, when).toContainText('Capital of Germany');
			await expect(card, when).not.toContainText(/Untitled chat|New chat/);
			await expectBubble(when);
			await card.scrollIntoViewIfNeeded();
			await settled(page);
			await testInfo.attach(`new-chat-${screen}-${when}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		};

		const waitingBox = await test.step('the message stands on the card while the answer is awaited', async () => {
			await expectBubble('waiting');
			await testInfo.attach(`new-chat-${screen}-waiting.png`, { body: await page.screenshot(), contentType: 'image/png' });
			return picture.boundingBox();
		});
		await test.step('the answer arrives and the card is whole', async () => {
			await expectWhole('after the answer');
			const now = await picture.boundingBox();
			expect([now?.width, now?.height], 'the picture area keeps its size').toEqual([waitingBox?.width, waitingBox?.height]);
		});
		await test.step('it is still there on the next visit', async () => {
			await openTimeline(page);
			await expectWhole('next visit');
		});
	});
}
