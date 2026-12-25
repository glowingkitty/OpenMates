/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * A question is never lost because the page was loaded again right after sending. The person types
 * on the timeline, sends, and reloads the moment the new card stands there, before the server has
 * said that it has the question. Afterwards the same card is there again: being answered or
 * answered, or it says "Not sent yet". The question goes out once and gets one answer.
 * The answer is a prepared one; sending, storing, reloading and sending again are real.
 */
export {};
import type { Page, TestInfo, WebSocket } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');

const { email, password, otpKey } = getTestAccount();
const QUESTION = 'What is the capital of Germany?';
const ANSWERED_MS = 90_000;
const NOT_SENT = 'Not sent yet';

type Frame = { type?: string; payload?: Record<string, unknown> };

function read(frame: string | Buffer): Frame {
	try {
		return JSON.parse(frame.toString()) as Frame;
	} catch {
		// Heartbeats are no messages of the app.
		return {};
	}
}

/** The answers the server starts, by chat; over all connections, so also those after the reload. */
function answersStarted(page: Page): Map<string, Set<string>> {
	const started = new Map<string, Set<string>>();
	page.on('websocket', (socket: WebSocket) => {
		socket.on('framereceived', ({ payload: frame }) => {
			const { type, payload } = read(frame);
			if (type !== 'ai_task_initiated') return;
			const chat = String(payload?.chat_id);
			started.set(chat, (started.get(chat) ?? new Set()).add(String(payload?.ai_task_id)));
		});
	});
	return started;
}

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
}

const cardIds = (page: Page): Promise<string[]> =>
	page.getByTestId('tl-card').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card-id') ?? ''));

const cardOf = (page: Page, id: string) => page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first();

/** Sends the question and gives the id of its card as soon as that stands on the timeline. */
async function sendUntilCard(page: Page): Promise<string> {
	const before = await cardIds(page);
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(withMockMarker(QUESTION, 'chat_flow_capital', 'instant'));
	await page.getByTestId('tl-send').click();
	const card = await page.waitForFunction(
		(known: string[]) =>
			[...document.querySelectorAll('[data-testid="tl-card"]')]
				.map((one) => one.getAttribute('data-card-id'))
				.find((id) => !!id && !known.includes(id)),
		before,
		{ timeout: ANSWERED_MS, polling: 'raf' }
	);
	return String(await card.jsonValue());
}

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('timeline: a question is still there when the page is loaded again right after sending', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	const started = answersStarted(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-reload-after-send');

	// Twice, because the reload meets the sending at a slightly different moment each time.
	for (const round of ['first', 'second']) {
		await test.step(`${round} question: reloaded as soon as its card stands there`, async () => {
			await openTimeline(page);
			const id = await sendUntilCard(page);
			await openTimeline(page);

			const card = cardOf(page, id);
			await expect(card, 'the card is there again').toBeVisible({ timeout: 60_000 });
			await settled(page);
			await testInfo.attach(`${round}-after-the-reload.png`, { body: await page.screenshot(), contentType: 'image/png' });

			// Either it is answered by itself, or the card says that it was not sent and waits for a tap.
			await expect
				.poll(async () => (await card.getAttribute('data-state')) === 'done' || (await card.innerText()).includes(NOT_SENT), {
					timeout: ANSWERED_MS,
					message: 'the card is answered or says that the question was not sent'
				})
				.toBe(true);
			const waits = (await card.innerText()).includes(NOT_SENT);
			await card.getByTestId('tl-hero-open').or(card).first().click();
			if (waits) await page.getByTestId('tl-msg-refused').click();

			await expect(page.getByTestId('tl-msg-user'), 'the question stands there once').toHaveCount(1, { timeout: 60_000 });
			await expect(page.getByTestId('tl-msg-user')).toContainText(QUESTION);
			await expect(page.getByTestId('tl-msg-assistant')).toContainText('Berlin', { timeout: ANSWERED_MS });
			await expect(page.getByTestId('tl-msg-assistant'), 'and has one answer').toHaveCount(1);
			expect(started.get(id)?.size ?? 0, 'the server started no second answer').toBeLessThanOrEqual(1);
			await settled(page);
			await testInfo.attach(`${round}-answered.png`, { body: await page.screenshot(), contentType: 'image/png' });
		});
	}
});
