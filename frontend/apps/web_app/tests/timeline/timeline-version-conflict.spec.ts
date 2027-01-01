/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * A question the server refuses because the chat has another version than this device expected.
 * The refusal is the real one: right before the question goes out, the version of the chat is raised
 * in the disposable database, as if something else had been written to it. The app sends the same
 * message once more by itself. Refused again, the question says that it was not sent, and a tap sends
 * it. In both cases it is stored once and answered once.
 */
export {};
import type { Page, TestInfo, WebSocketRoute } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { sql } = require('./helpers/isolated-chat-dates');
const { settled } = require('./helpers/settled');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');

const { email, password, otpKey } = getTestAccount();
const ANSWERED_MS = 90_000;
const SENDS = ['chat_turn_admit', 'chat_turn_preflight'];

type Body = Record<string, unknown> & { message_id?: string; chat_id?: string; code?: string };

/** Raises the chat's version before each of the next `raises` sends; notes what was sent and refused. */
async function watchSends(page: Page) {
	const seen = { sent: [] as { chat: string; message: string }[], conflicts: 0, raises: 0 };
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const server = socket.connectToServer();
		const read = (frame: string | Buffer): { type?: string; payload: Body } => {
			try {
				const { type, payload } = JSON.parse(frame.toString());
				return { type, payload: payload ?? {} };
			} catch {
				// Heartbeats are no messages of the app.
				return { payload: {} };
			}
		};
		socket.onMessage((frame) => {
			const { type, payload } = read(frame);
			if (type && SENDS.includes(type)) {
				const chat = String(payload.chat_id);
				if (!/^[0-9a-f-]{36}$/i.test(chat)) throw new Error('Expected the chat of the question');
				seen.sent.push({ chat, message: String(payload.message_id) });
				if (seen.raises > 0) {
					seen.raises -= 1;
					sql(`UPDATE chats SET messages_v = messages_v + 1 WHERE id::text = '${chat}';`);
				}
			}
			server.send(frame);
		});
		server.onMessage((frame) => {
			const { type, payload } = read(frame);
			if (type === 'error' && payload.code === 'version_conflict') seen.conflicts += 1;
			socket.send(frame);
		});
	});
	return seen;
}

async function ask(page: Page, words: string): Promise<void> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(words);
	await page.getByTestId('tl-send').click();
	await expect(field, 'the words have gone out').toHaveCount(0, { timeout: ANSWERED_MS });
}

/** A chat with one stored answer, opened on the timeline. */
async function answeredChat(page: Page): Promise<Awaited<ReturnType<typeof watchSends>> & { chat: string }> {
	const seen = await watchSends(page);
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-version-conflict');
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	await ask(page, withMockMarker('What is the capital of Germany?', 'chat_flow_capital', 'instant'));
	await expect.poll(() => seen.sent.length, { timeout: 60_000 }).toBeGreaterThan(0);
	const chat = seen.sent[0].chat;
	await expect.poll(() => rows(chat, 'assistant'), { timeout: ANSWERED_MS, message: 'the first answer is stored' }).toBe(1);
	await page.locator(`[data-testid="tl-card"][data-card-id="${chat}"]`).first().getByTestId('tl-hero-open').click();
	await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1, { timeout: 60_000 });
	return Object.assign(seen, { chat });
}

const rows = (chat: string, role: 'user' | 'assistant'): number =>
	Number(sql(`SELECT count(*) FROM messages WHERE chat_id::text = '${chat}' AND role = '${role}';`)[0]);

/** Stored once, answered once, on the screen and on the server. */
async function onceEach(page: Page, chat: string, testInfo: TestInfo, name: string): Promise<void> {
	await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(2, { timeout: ANSWERED_MS });
	await expect(page.getByTestId('tl-msg-user')).toHaveCount(2);
	await expect(page.getByTestId('tl-msg-refused')).toHaveCount(0);
	await expect.poll(() => rows(chat, 'assistant'), { timeout: ANSWERED_MS }).toBe(2);
	expect(rows(chat, 'user')).toBe(2);
	await expect(page.getByText('Server error')).toHaveCount(0);
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

const SECOND = withMockMarker('Help me plan an open source conference.', 'chat_recommendations', 'instant');

test.describe.configure({ retries: 0 });
// The server compares the version of an existing chat only in the mode dev and production run in.
test.beforeAll(() => {
	if (process.env.OPENMATES_CI_ISOLATED === '1') ensureIsolatedRecoveryEpoch('timeline/timeline-version-conflict.spec.ts');
});
test.beforeEach(async ({ page }: { page: Page }) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	test.skip(process.env.OPENMATES_CI_ISOLATED !== '1', 'Raises a version in the disposable database of isolated CI');
	await page.setViewportSize({ width: 390, height: 844 });
});

// contract-test: direct surface=gui.web assertions=chats.message.identity-idempotent
test('timeline: a question refused for the chat version goes out once more by itself', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	const seen = await answeredChat(page);
	const before = seen.sent.length;
	seen.raises = 1;
	await ask(page, SECOND);
	await expect.poll(() => seen.conflicts, { timeout: 60_000, message: 'the server refuses it' }).toBe(1);
	await onceEach(page, seen.chat, testInfo, 'answered-by-itself');
	const tries = seen.sent.slice(before);
	expect(tries.length, 'sent twice at most').toBe(2);
	expect(new Set(tries.map((t) => t.message)).size, 'with the same message id').toBe(1);
	expect(seen.conflicts).toBe(1);
});

// contract-test: direct surface=gui.web assertions=chats.message.identity-idempotent
test('timeline: refused twice, the question says it was not sent and a tap sends it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	const seen = await answeredChat(page);
	const before = seen.sent.length;
	seen.raises = 2;
	await ask(page, SECOND);
	const again = page.getByTestId('tl-msg-refused');
	await expect(again).toHaveText('Not sent yet. Tap to try again.', { timeout: 90_000 });
	expect(seen.conflicts).toBe(2);
	await settled(page);
	await testInfo.attach('not-sent.png', { body: await page.screenshot(), contentType: 'image/png' });
	await page.waitForTimeout(15_000); // playwright-determinism: allow (proves that nothing is sent later; nothing on the page announces that)
	expect(seen.sent.length - before, 'nothing goes out by itself any more').toBe(2);
	expect(rows(seen.chat, 'user')).toBe(1);
	await again.click();
	await onceEach(page, seen.chat, testInfo, 'answered-after-a-tap');
	expect(new Set(seen.sent.slice(before).map((t) => t.message)).size, 'the same message id every time').toBe(1);
});
