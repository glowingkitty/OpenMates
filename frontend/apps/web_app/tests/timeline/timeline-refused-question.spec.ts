/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * A question the server does not take is never left standing as if an answer were coming. The server
 * keeps three chats ready and gives none of them up while a result in it waits for this device's
 * confirmation. Here those confirmations are held back for three answers, so the server itself refuses
 * the fourth question. The answers are prepared ones, the refusal and the second try are real.
 */
export {};
import type { Page, TestInfo, WebSocketRoute } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');

const { email, password, otpKey } = getTestAccount();
const TRAINS = ['Find train connections from Berlin to Munich', 'Which trains go from Berlin to Munich in May?', 'Trains from Berlin to Munich on a Sunday'];
const QUESTION = 'What is the capital of Germany?';
const ANSWERED_MS = 90_000;

type Frame = { type?: string; payload?: Record<string, unknown> };

function read(frame: string | Buffer): Frame {
	try {
		return JSON.parse(frame.toString()) as Frame;
	} catch {
		// Heartbeats are no messages of the app.
		return {};
	}
}

/** Holds back what confirms a result as stored until `release`, and notes what the server says. */
async function holdConfirmations(page: Page) {
	const seen = { finished: new Map<string, string>(), results: new Set<string>(), confirmed: new Set<string>(), refused: [] as string[] };
	let held: (string | Buffer)[] = [];
	// Sending again opens a new connection; what was held back goes out over the one in use.
	let server: WebSocketRoute | undefined;
	let holding = true;
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const own = socket.connectToServer();
		server = own;
		socket.onMessage((frame) => {
			const { type, payload } = read(frame);
			if (type === 'store_embed') seen.results.add(String(payload?.embed_id));
			if (type === 'store_embed' && holding) held.push(frame);
			else own.send(frame);
		});
		own.onMessage((frame) => {
			const { type, payload } = read(frame);
			if (type === 'send_embed_data' && payload?.status === 'finished') seen.finished.set(String(payload.embed_id), String(payload.chat_id));
			if (type === 'store_embed_confirmed') seen.confirmed.add(String(payload?.embed_id));
			if (type === 'error' && String(payload?.message).startsWith('Failed to process message')) seen.refused.push(String(payload?.chat_id));
			socket.send(frame);
		});
	});
	const release = (): void => {
		holding = false;
		for (const frame of held) server?.send(frame);
		held = [];
	};
	return { seen, release };
}

async function ask(page: Page, words: string): Promise<void> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(words);
	await page.getByTestId('tl-send').click();
	await expect(field, 'the words have gone out').toHaveCount(0, { timeout: ANSWERED_MS });
}

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('timeline: a question the server refuses says so and goes out with a second try', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	const { seen, release } = await holdConfirmations(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-refused-question');
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

	await test.step('three answers whose results are not confirmed', async () => {
		for (const [i, words] of TRAINS.entries()) {
			await ask(page, withMockMarker(words, 'travel_train_web', 'instant'));
			await expect.poll(() => seen.results.size, { timeout: ANSWERED_MS, message: `result ${i + 1} wants to be confirmed` }).toBeGreaterThan(i);
		}
	});

	await test.step('the server refuses the fourth question, and the person is told', async () => {
		await ask(page, withMockMarker(QUESTION, 'chat_flow_capital', 'instant'));
		await expect.poll(() => seen.refused.length, { timeout: 60_000, message: 'the server refuses it' }).toBe(1);
		await expect(page.getByTestId('tl-toast')).toContainText('A question was not sent');
		await expect(page.getByText('Server error'), 'one notice, not two').toHaveCount(0);
		await testInfo.attach('refused-on-the-timeline.png', { body: await page.screenshot(), contentType: 'image/png' });
	});

	const again = page.getByTestId('tl-msg-refused');
	await test.step('its chat says it below the question', async () => {
		await page.locator(`[data-testid="tl-card"][data-card-id="${seen.refused[0]}"]`).first().click();
		await expect(again).toHaveText('Not sent yet. Tap to try again.', { timeout: 30_000 });
		await expect(again).toBeInViewport();
		await expect(page.getByTestId('tl-chat-working'), 'nothing claims that an answer is coming').toHaveCount(0);
		await settled(page);
		await testInfo.attach('refused-in-its-chat.png', { body: await page.screenshot(), contentType: 'image/png' });
	});

	await test.step('refused once more, it says so once more', async () => {
		await again.click();
		await expect.poll(() => seen.refused.length, { timeout: 60_000 }).toBe(2);
		await expect(again).toBeVisible();
		await expect(page.getByText('Server error')).toHaveCount(0);
	});

	await test.step('a tap sends it as soon as the server can take it, and only once', async () => {
		release();
		// The server takes a fourth question once a chat has all its results confirmed. Two of the three must
		// be through: those of the first chat, cut off by the new connection above, may stay unconfirmed.
		const waiting = (): number => new Set([...seen.finished].filter(([id]) => !seen.confirmed.has(id)).map(([, chat]) => chat)).size;
		await expect.poll(waiting, { timeout: ANSWERED_MS, message: 'chats whose results still wait' }).toBeLessThanOrEqual(1);
		await again.click();
		await expect(page.getByTestId('tl-msg-assistant')).toContainText('Berlin', { timeout: ANSWERED_MS });
		await expect(again).toHaveCount(0);
		await expect(page.getByTestId('tl-msg-user'), 'the question stands there once').toHaveCount(1);
		await expect(page.getByTestId('tl-msg-assistant'), 'and has one answer').toHaveCount(1);
		await settled(page);
		await testInfo.attach('answered-after-all.png', { body: await page.screenshot(), contentType: 'image/png' });
	});
});
