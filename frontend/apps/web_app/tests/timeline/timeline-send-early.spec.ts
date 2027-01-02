/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * A message sent right after the page has opened is checked for personal data, never refused. The
 * privacy settings are still arriving then, and each arrival makes the detector drop the check that
 * is running. Here they arrive exactly during a check, more often than any page load does it, then
 * without end. The many fresh visits are in timeline-send-visits-*.spec.ts, one file for each
 * engine, because each file has its own time limit.
 */
export {};
import type { Browser, ConsoleMessage, Page, TestInfo, WebSocket, WebSocketRoute } from '@playwright/test';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { CHECKED_MS, QUESTION, expectHidden, outcome, refused, watch, writeAndSend } = require('./helpers/early-send');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { LAPTOP, signedInDevice } = require('./helpers/webkit-devices');

const { email, password, otpKey } = getTestAccount();

test.describe.configure({ retries: 0 });

type Interrupted = Window & { __interruptions?: number };

/** From now on the settings arrive while the next `times` checks are running. */
async function interruptChecks(page: Page, times: number): Promise<void> {
	await page.evaluate((count: number) => {
		const w = window as Interrupted;
		const first = w.__interruptions === undefined;
		w.__interruptions = count;
		if (!first) return;
		const post = Worker.prototype.postMessage;
		Worker.prototype.postMessage = function (this: Worker, ...args: unknown[]) {
			Reflect.apply(post, this, args);
			if ((args[0] as { kind?: string } | null)?.kind !== 'scan' || !w.__interruptions) return;
			w.__interruptions -= 1;
			window.dispatchEvent(new CustomEvent('appSettingsMemoriesSyncReady', { detail: {} }));
		} as typeof post;
	}, times);
}

// contract-test: tooling
test('timeline: settings that arrive during the check start it again; only without end is it said', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	const seen = watch(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-send-early');

	await test.step('five interrupted checks in a row: the message is still checked', async () => {
		await page.goto('/dev/timeline?day=day&theme=light');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		await interruptChecks(page, 5);
		await writeAndSend(page);
		const ended = await outcome(page);
		await testInfo.attach('after-five.json', { body: JSON.stringify(seen.unfinished), contentType: 'application/json' });
		expect(ended, 'sent, no refusal').toBe('sent');
		expect(seen.unfinished.length, 'the checks were really interrupted').toBeGreaterThanOrEqual(5);
	});

	await test.step('without end: the field says so in plain words, and a tap tries again', async () => {
		await expect.poll(() => seen.sent).toBeGreaterThan(0);
		const before = seen.sent;
		await interruptChecks(page, 100_000);
		await writeAndSend(page);
		await expect(page.getByTestId('tl-checking'), 'the person sees that it is still being checked').toBeVisible({ timeout: 5_000 });
		await expect(page.getByTestId('tl-field'), 'the words stay while it is checked').toHaveText(QUESTION);
		await testInfo.attach('still-checking.png', { body: await page.screenshot(), contentType: 'image/png' });
		await expect(refused(page)).toHaveText('Not sent yet. Tap to try again.', { timeout: CHECKED_MS });
		await expect(page.getByTestId('tl-checking')).toHaveCount(0);
		await expect(page.getByTestId('tl-field'), 'the words stay').toHaveText(QUESTION);
		await testInfo.attach('not-sent-yet.png', { body: await page.screenshot(), contentType: 'image/png' });
		expect(seen.sent, 'nothing has left the device meanwhile').toBe(before);
		await interruptChecks(page, 0);
		await refused(page).click();
		await expect(refused(page)).toHaveCount(0);
		expect(await outcome(page), 'the tap sends it').toBe('sent');
		await expect.poll(() => seen.sent).toBeGreaterThan(before);
	});
	expectHidden(seen);
});

// contract-test: tooling
test('timeline: a message behind one that is never confirmed is not held for good', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	// This stack runs the older chat protocol: a message waits until the answer to the one before
	// it is confirmed as stored. That one confirmation is lost here, everything else is the real thing.
	let lost = 0;
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const server = socket.connectToServer();
		server.onMessage((frame) => {
			if (frame.toString().includes('"ai_response_storage_confirmed"')) lost += 1;
			else socket.send(frame);
		});
	});
	const seen = watch(page);
	let ended = 0;
	page.on('console', (message: ConsoleMessage) => {
		if (message.text().includes('the message waited too long behind an earlier one')) ended += 1;
	});
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-send-behind');

	// Two messages of one chat: words typed in the opened conversation. On the timeline each has its own chat.
	await page.goto('/dev/timeline?day=day&theme=light');
	await page.getByTestId('tl-conversation-handle').click({ timeout: 60_000 });
	await writeAndSend(page);
	expect(await outcome(page), 'the first message goes out').toBe('sent');
	await expect.poll(() => lost, { timeout: 90_000, message: 'its answer was stored and the confirmation lost' }).toBeGreaterThan(0);
	const before = seen.sent;

	const from = Date.now();
	await writeAndSend(page);
	await expect(refused(page)).toHaveText('Not sent yet. Tap to try again.', { timeout: 60_000 });
	const ms = Date.now() - from;
	await expect(page.getByTestId('tl-notices'), 'the field says it, no notice lies over the timeline').not.toContainText('could not be sent');
	await testInfo.attach('waited-too-long.png', { body: await page.screenshot(), contentType: 'image/png' });
	await testInfo.attach('ends.json', { body: JSON.stringify({ ms, lost, ended }), contentType: 'application/json' });
	await expect(page.getByTestId('tl-field'), 'the words stay').toHaveText(QUESTION);
	expect(ended, 'it waited behind the first one until its time was over').toBe(1);
	expect(ms, 'within the 30 seconds, and a moment to show it').toBeLessThan(40_000);
	expect(seen.sent, 'nothing has left the device').toBe(before);

	await refused(page).click();
	expect(await outcome(page), 'the tap sends it').toBe('sent');
	await expect.poll(() => seen.sent).toBeGreaterThan(before);
	expectHidden(seen);
});

// contract-test: tooling
test('timeline: a pressed suggestion that cannot be checked leaves the chat again and can be pressed once more', async (
	{ page: first, browser }: { page: Page; browser: Browser },
	testInfo: TestInfo
) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(first);
	const words = 'Say it in one sentence';
	const chat = {
		id: randomUUID(),
		title: 'Capital of Germany',
		question: 'What is the capital of Germany?',
		answer: 'The capital of Germany is Berlin.',
		icon: 'book-open',
		category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600,
		embeds: [],
		followUps: [words, 'Give me an example']
	};
	await first.goto('/dev/timeline');
	await expect(first.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(first, [chat]);
	// Suggestions are stored after the chat itself; a new device gets both together.
	const { context, page }: { context: { close(): Promise<void> }; page: Page } = await signedInDevice(browser, LAPTOP);
	let sent = 0;
	page.on('websocket', (socket: WebSocket) =>
		socket.on('framesent', ({ payload }: { payload: string | Buffer }) => {
			if (payload.toString().includes(words)) sent += 1;
		})
	);
	await page.goto(`/dev/timeline?card=${chat.id}&mode=chat`);
	const suggestions = page.getByTestId('tl-follow-up');
	await expect(suggestions).toHaveCount(2, { timeout: 90_000 });
	await settled(page);
	const before = sent;

	await interruptChecks(page, 100_000);
	await suggestions.filter({ hasText: words }).click();
	const pressed = page.getByTestId('tl-msg-pressed').filter({ hasText: words });
	await expect(pressed, 'the press shows while it is checked').toBeVisible({ timeout: 1_000 });
	await expect(page.getByTestId('tl-chat-checking')).toBeVisible();
	await expect(page.getByTestId('tl-toast'), 'the person is told').toBeVisible({ timeout: CHECKED_MS });
	await testInfo.attach('suggestion-not-sent.png', { body: await page.screenshot(), contentType: 'image/png' });
	await expect(pressed, 'the words leave the chat').toHaveCount(0);
	await expect(page.getByTestId('tl-msg-user'), 'no question stays behind').toHaveCount(1);
	await expect(suggestions, 'the suggestions are back').toHaveCount(2);
	expect(sent, 'nothing has left the device').toBe(before);

	await interruptChecks(page, 0);
	await suggestions.filter({ hasText: words }).click();
	await expect(page.getByTestId('tl-msg-user').filter({ hasText: words }), 'the second press sends it').toHaveCount(1, { timeout: CHECKED_MS });
	await expect.poll(() => sent, { timeout: 60_000 }).toBeGreaterThan(before);
	await context.close();
});
