/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * A question of the timeline leaves in one frame. What the server refused before, it refuses then
 * too, and the person is told the same: no credits left, and a chat that another device deleted.
 * Each is sent on both ways, the way before by taking the offer of the one frame out of what the
 * server says it can do. A draft of the same chat on a second device stays while the timeline sends.
 * The refusals are real. The wallet is emptied in the disposable database of the isolated run.
 */
export {};
import type { Browser, Page, TestInfo, WebSocketRoute } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { sql } = require('./helpers/isolated-chat-dates');
const { emptyWallet } = require('./helpers/empty-wallet');
const { settled } = require('./helpers/settled');

const QUESTION = 'What is the capital of Germany?';
const NEXT = 'And how many people live there?';
/** Stands for the encrypted words of a draft; the server only stores and hands them on. */
const DRAFT = 'c3ludGhldGljLWVuY3J5cHRlZC1kcmFmdA==';
const OFFER = 'chat_turn_admit_keeps_draft_v1';
const ANSWERED_MS = 90_000;
const WAYS = ['one frame', 'the way before'] as const;
type Way = (typeof WAYS)[number];
type Frame = { type?: string; payload?: Record<string, unknown> };

function read(frame: string | Buffer): Frame {
	try {
		return JSON.parse(frame.toString()) as Frame;
	} catch {
		// Heartbeats are no messages of the app.
		return {};
	}
}

/** Notes what the page sends and is told, and can keep the deletion of a chat from it. */
async function onTheWay(page: Page, way: Way): Promise<{ sent: string[]; told: string[]; deletionHeld: boolean }> {
	const seen = { sent: [] as string[], told: [] as string[], deletionHeld: false };
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const server = socket.connectToServer();
		socket.onMessage((frame) => {
			const { type } = read(frame);
			if (type === 'chat_turn_admit' || type === 'chat_turn_preflight') seen.sent.push(type);
			server.send(frame);
		});
		server.onMessage((frame) => {
			const message = read(frame);
			if (message.type === 'chat_deleted') {
				seen.deletionHeld = true;
				return;
			}
			if (message.type === 'error' || String(message.type).includes('preflight')) seen.told.push(`${message.type}: ${String(message.payload?.code ?? '')}`);
			const offered = message.payload?.capabilities;
			if (way === 'the way before' && message.type === 'server_capabilities' && Array.isArray(offered)) {
				socket.send(JSON.stringify({ ...message, payload: { ...message.payload, capabilities: offered.filter((one) => one !== OFFER) } }));
			} else socket.send(frame);
		});
	});
	return seen;
}

const first = (way: Way): string => (way === 'one frame' ? 'chat_turn_admit' : 'chat_turn_preflight');

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day&theme=light');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
}

async function type(page: Page, words: string): Promise<void> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60_000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(words);
	await page.getByTestId('tl-send').click();
}

const newest = (page: Page) => page.locator('[data-testid="tl-card"][data-hero="true"]').first();

/** An answered question on the timeline, its chat open; returns the chat. */
async function answeredChat(page: Page): Promise<string> {
	await openTimeline(page);
	await settled(page);
	await type(page, withMockMarker(QUESTION, 'chat_flow_capital', 'instant'));
	const card = newest(page);
	await expect(card).toContainText('Berlin', { timeout: ANSWERED_MS });
	await expect(card).toHaveAttribute('data-state', 'done', { timeout: ANSWERED_MS });
	const id = String(await card.getAttribute('data-card-id'));
	await settled(page);
	await card.click();
	await expect(page.getByTestId('tl-chat')).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(1);
	return id;
}

interface SecondDevice {
	/** Sends one message of the app's own protocol over this device's connection. */
	say(type: string, payload: Record<string, unknown>): void;
	heard: Frame[];
	close(): Promise<void>;
}

/** The same account signed in on another device. The timeline deletes no chats and keeps no drafts on the server, other clients do. */
async function secondDevice(browser: Browser, page: Page, chat: string): Promise<SecondDevice> {
	const context = await createIsolatedBrowserContext(
		browser,
		declareTestState({ browserStorage: 'fresh', account: 'same account, second device', chat, notifications: 'default', securityReminders: 'default' }),
		{ baseURL: new URL(page.url()).origin }
	);
	const other: Page = await context.newPage();
	const heard: Frame[] = [];
	let line: WebSocketRoute | null = null;
	await other.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const server = socket.connectToServer();
		socket.onMessage((frame) => server.send(frame));
		server.onMessage((frame) => {
			const message = read(frame);
			if (message.type === 'server_capabilities') line = server;
			heard.push(message);
			socket.send(frame);
		});
	});
	await loginToTestAccount(other);
	await expect(other.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await expect.poll(() => line !== null, { timeout: 30_000, message: 'the second device is connected' }).toBe(true);
	return { say: (type, payload) => line!.send(JSON.stringify({ type, payload })), heard, close: () => context.close() };
}

test.describe.configure({ retries: 0 });
test.beforeEach(async ({ page }: { page: Page }) => {
	test.skip(process.env.OPENMATES_CI_ISOLATED !== '1', 'Uses the disposable database of isolated CI');
	test.setTimeout(8 * 60_000);
	await page.setViewportSize({ width: 390, height: 844 });
});

for (const way of WAYS) {
	// contract-test: tooling
	test(`timeline: without credits a question is refused before an answer starts (${way})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		const account = getTestAccount(2);
		skipWithoutCredentials(test, account.email, account.password, account.otpKey);
		const seen = await onTheWay(page, way);
		await loginToTestAccount(page, undefined, undefined, { credentials: account });
		emptyWallet(account.email);
		await openTimeline(page);
		await settled(page);
		await type(page, QUESTION);
		await expect.poll(() => seen.sent[0], { timeout: 30_000 }).toBe(first(way));

		const card = newest(page);
		await expect(card).toContainText(QUESTION, { timeout: 30_000 });
		await testInfo.attach('card.png', { body: await page.screenshot(), contentType: 'image/png' });
		await card.click();
		const chat = page.getByTestId('tl-chat');
		await expect(chat, 'the words of the app about an empty wallet').toContainText(/You don['’]t have enough credits to complete this request/, { timeout: ANSWERED_MS });
		await expect(page.getByTestId('tl-msg-user'), 'the question is not lost').toHaveCount(1);
		await expect(page.getByTestId('tl-msg-user')).toContainText(QUESTION);
		await expect(page.getByTestId('tl-chat-working'), 'nothing claims that an answer is coming').toHaveCount(0);
		await settled(page);
		await testInfo.attach('chat.png', { body: await page.screenshot(), contentType: 'image/png' });
	});

	// contract-test: tooling
	test(`timeline: a question into a chat that another device deleted is refused and kept (${way})`, async (
		{ page, browser }: { page: Page; browser: Browser },
		testInfo: TestInfo
	) => {
		const account = getTestAccount();
		skipWithoutCredentials(test, account.email, account.password, account.otpKey);
		const seen = await onTheWay(page, way);
		await loginToTestAccount(page);
		await installE2EServerContentOverrideGate(page, 'timeline-one-frame');
		const id = await answeredChat(page);
		const messages = (): number => Number(sql(`SELECT count(*) FROM messages WHERE chat_id::text = '${id}';`)[0]);
		await expect.poll(messages, { timeout: ANSWERED_MS }).toBe(2);

		const other = await secondDevice(browser, page, 'the chat it deletes');
		other.say('delete_chat', { chatId: id, removeProjectEmbeds: false });
		await expect.poll(messages, { timeout: ANSWERED_MS, message: 'the chat is gone from the server' }).toBe(0);
		expect(seen.deletionHeld, 'this device was told, and the test kept it from the page').toBe(true);

		seen.sent.length = 0;
		seen.told.length = 0;
		await type(page, withMockMarker(NEXT, 'chat_flow_capital', 'instant'));
		await expect.poll(() => seen.sent[0], { timeout: 30_000 }).toBe(first(way));
		const again = page.getByTestId('tl-msg-refused');
		try {
			await expect(again).toHaveText('Not sent yet. Tap to try again.', { timeout: 60_000 });
			await expect(page.getByTestId('tl-msg-user').last(), 'the question is not lost').toContainText(NEXT);
			await expect(page.getByTestId('tl-msg-assistant'), 'and has no answer').toHaveCount(1);
			expect(messages(), 'nothing is written into the deleted chat').toBe(0);
			await testInfo.attach('deleted-refused.png', { body: await page.screenshot(), contentType: 'image/png' });

			await again.click();
			await expect(page.getByTestId('tl-msg-user'), 'a new chat with only this question').toHaveCount(1, { timeout: 60_000 });
			await expect(page.getByTestId('tl-msg-user')).toContainText(NEXT);
			await expect(page.getByTestId('tl-msg-assistant')).toContainText('Berlin', { timeout: ANSWERED_MS });
			await expect(again).toHaveCount(0);
			expect(messages(), 'still nothing in the deleted chat').toBe(0);
		} finally {
			console.log(`[one-frame] deleted chat, ${way}: told ${JSON.stringify(seen.told)}`);
			await testInfo.attach('deleted.png', { body: await page.screenshot(), contentType: 'image/png' });
			await other.close();
		}
	});
}

// contract-test: tooling
test('timeline: a draft on a second device stays while the timeline sends into the same chat', async (
	{ page, browser }: { page: Page; browser: Browser },
	testInfo: TestInfo
) => {
	const account = getTestAccount();
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	const seen = await onTheWay(page, 'one frame');
	await loginToTestAccount(page);
	await installE2EServerContentOverrideGate(page, 'timeline-one-frame');
	const id = await answeredChat(page);

	const other = await secondDevice(browser, page, 'the chat with a draft');
	const about = (type: string): Frame[] => other.heard.filter((frame) => frame.type === type && frame.payload?.chat_id === id);
	other.say('update_draft', { chat_id: id, encrypted_draft_md: DRAFT, encrypted_draft_preview: DRAFT });
	await expect.poll(() => about('draft_update_receipt').length, { timeout: 30_000, message: 'the server has the draft' }).toBe(1);
	const version = Number(about('draft_update_receipt')[0].payload?.draft_v);
	expect(version).toBeGreaterThan(0);

	seen.sent.length = 0;
	await type(page, withMockMarker(NEXT, 'chat_flow_capital', 'instant'));
	await expect.poll(() => seen.sent[0], { timeout: 30_000 }).toBe('chat_turn_admit');
	await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(2, { timeout: ANSWERED_MS });

	other.say('get_draft_versions', { chats: [{ chat_id: id, client_draft_v: version }] });
	const versions = (): unknown => (other.heard.filter((frame) => frame.type === 'draft_versions_response').at(-1)?.payload?.versions as Record<string, number> | undefined)?.[id];
	await expect.poll(versions, { timeout: 30_000, message: 'the server still has the same draft' }).toBe(version);
	expect(about('draft_deleted'), 'and told nobody that it is gone').toEqual([]);
	await testInfo.attach('second-question.png', { body: await page.screenshot(), contentType: 'image/png' });
	await other.close();
});
