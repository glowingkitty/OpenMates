/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens
/**
 * Questions that only the user may answer, on the timeline: they are noticed while their chat is
 * closed, they stand in the opened chat, and nothing is sent before a press.
 * Yes: a real memory that asks first, requested by the server for a recorded turn; the answer uses it.
 * No: the question about running code (its first message is put on the socket here, the rest is real)
 * and the one about a connected account. A yes for a connected account needs a real account of another
 * service and is not covered.
 */
export {};
import type { Page, TestInfo, WebSocketRoute } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const ANSWERS = ['app_settings_memories_confirmed', 'e2b_upload_consent_answer', 'connected_account_permission_confirmed'];

test.describe.configure({ retries: 0 });

type Frame = { type?: string; payload?: Record<string, unknown> };

/** Stands between the page and the server: every answer the page sends, and a way to ask it something. */
async function onTheLine(page: Page): Promise<{ answers: Frame[]; ask: (type: string, payload: Record<string, unknown>) => void }> {
	const answers: Frame[] = [];
	// The core opens a second connection for the question about code; the server tells every connection.
	let lines: WebSocketRoute[] = [];
	page.on('request', (request) => {
		if (request.isNavigationRequest() && request.frame() === page.mainFrame()) lines = [];
	});
	await page.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		lines.push(socket);
		const server = socket.connectToServer();
		socket.onMessage((message) => {
			let frame: Frame = {};
			try {
				frame = JSON.parse(String(message));
			} catch {
				// Heartbeats are no messages of the app.
			}
			if (ANSWERS.includes(String(frame.type))) answers.push(frame);
			server.send(message);
		});
	});
	return { answers, ask: (type, payload) => lines.forEach((line) => line.send(JSON.stringify({ type, payload }))) };
}

async function openTimeline(page: Page, query: string): Promise<void> {
	await page.goto(`/?day=day&${query}`, { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-confirmed', 'true', { timeout: 90_000 });
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

const finished = (title: string): FinishedChat => ({
	id: randomUUID(), title, question: 'Can you add up my hours?', answer: 'I can run a small program for that.',
	icon: 'book-open', category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - 600, embeds: []
});

// contract-test: direct surface=gui.web assertions=app-memories.conversation.explicit-approval
test('timeline: yes to a memory question lets the answer use the memory', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 1280, height: 800 });
	const { answers } = await onTheLine(page);
	await loginToTestAccount(page);

	await openTimeline(page, 'theme=light&view=settings&set=settings_memories');
	await page.getByTestId('memory-create').click();
	await page.getByTestId('rule-title').fill('Career profile');
	await page.getByTestId('rule-body').click();
	await page.keyboard.insertText('I work as a sales lead at Example Retail GmbH.');
	await page.getByTestId('memory-load-mode').selectOption('ask_first');
	await page.getByTestId('rule-save').click();
	await expect(page.getByTestId('memories-editor')).toHaveAttribute('data-page', 'list', { timeout: 30_000 });

	await openTimeline(page, 'theme=light');
	await page.getByTestId('tl-type').click();
	await page.getByTestId('tl-field').click();
	await page.keyboard.insertText(withMockMarker('Which employer should I mention in my cover letter?', 'memory_reuse_load', 'fast'));
	await page.getByTestId('tl-send').click();

	const dialog = page.getByTestId('app-settings-memories-permission-dialog');
	const notice = page.getByTestId('notification').filter({ hasText: 'waiting for your permission' });
	await expect(notice.or(dialog).first()).toBeVisible({ timeout: 90_000 });
	if (await notice.isVisible()) await notice.getByTestId('notification-action').click();
	await expect(dialog).toBeInViewport({ timeout: 30_000 });
	await expect(dialog).toContainText('Career profile');
	await picture(page, testInfo, 'memory-question-laptop');
	expect(answers, 'nothing is sent before a press').toEqual([]);

	await dialog.getByTestId('btn-include').click();
	await expect(page.getByTestId('tl-msg-assistant').last()).toContainText('Example Retail GmbH', { timeout: 120_000 });
	await expect(dialog).toHaveCount(0);
	expect(answers.map((f) => f.type)).toEqual(['app_settings_memories_confirmed']);
	expect(answers[0].payload?.app_settings_memories).toHaveLength(1);
	await picture(page, testInfo, 'memory-answer-laptop');
});

// contract-test: direct surface=gui.web assertions=code-run.e2b.upload-consent
test('timeline: a question in a closed chat is noticed, silence sends nothing, and no is sent as no', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	const { answers, ask } = await onTheLine(page);
	await loginToTestAccount(page);
	const chats = [finished('Hours of the week'), finished('Hours of the month')];
	const helper = await page.context().newPage();
	await openTimeline(helper, 'theme=light');
	await storeFinishedChats(helper, chats);
	await helper.close();
	await openTimeline(page, 'theme=dark');
	await expect(page.locator(`[data-card-id="${chats[1].id}"]`).first()).toBeVisible({ timeout: 90_000 });

	const code = page.getByTestId('e2b-consent-request');
	const notice = page.getByTestId('notification').filter({ hasText: 'waiting' });

	await test.step('running code: noticed while the chat is closed, and "View" opens it', async () => {
		ask('request_e2b_upload_consent', { request_id: randomUUID(), chat_id: chats[0].id, version: 1 });
		await expect(notice).toBeVisible({ timeout: 60_000 });
		await picture(page, testInfo, 'notice-phone');
		await notice.getByTestId('notification-action').click();
		await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chats[0].id);
		await expect(code).toBeInViewport({ timeout: 60_000 });
		await expect(notice).toHaveCount(0);
		await picture(page, testInfo, 'code-question-phone');
	});

	await test.step('it still waits after a reload, and nothing was sent without a press', async () => {
		await openTimeline(page, `theme=dark&card=${chats[0].id}&mode=chat`);
		await expect(code).toHaveAttribute('data-answered', 'none', { timeout: 60_000 });
		await settled(page);
		await expect(code).toBeInViewport();
		await expect(page.getByTestId('tl-msg-assistant').last(), 'the messages stay in sight').toBeInViewport();
		expect(answers).toEqual([]);
	});

	await test.step('no is sent as no', async () => {
		await code.getByTestId('e2b-consent-not-now').click();
		await expect(code).toHaveAttribute('data-answered', 'not_now', { timeout: 30_000 });
		expect(answers.map((f) => [f.type, f.payload?.choice])).toEqual([['e2b_upload_consent_answer', 'not_now']]);
	});

	await test.step('a connected account: noticed, opened with "View", and no is sent as no', async () => {
		ask('request_connected_account_permission', {
			request_id: randomUUID(), chat_id: chats[1].id, message_id: randomUUID(), app_id: 'calendar', skill_id: 'get-events', action: 'read', required_actions: ['read'],
			accounts: [{ connected_account_id: 'example-account', app_id: 'calendar', label: 'Example calendar', capabilities: ['read'] }]
		});
		await notice.getByTestId('notification-action').click({ timeout: 30_000 });
		await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chats[1].id);
		const account = page.getByTestId('connected-account-permission-dialog');
		await expect(account).toBeInViewport({ timeout: 30_000 });
		await picture(page, testInfo, 'account-question-phone');
		expect(answers, 'still only the first answer').toHaveLength(1);
		await account.getByTestId('btn-reject-connected-account').click();
		await expect(account).toHaveCount(0);
		expect(answers[1]).toMatchObject({ type: 'connected_account_permission_confirmed', payload: { approved: false } });
	});

	await test.step('yes to running code is sent as yes', async () => {
		ask('request_e2b_upload_consent', { request_id: randomUUID(), chat_id: chats[1].id, version: 1 });
		await expect(code).toBeInViewport({ timeout: 60_000 });
		await code.getByTestId('e2b-consent-allow').click();
		await expect(code).toHaveAttribute('data-answered', 'allow', { timeout: 30_000 });
		expect(answers[2]).toMatchObject({ type: 'e2b_upload_consent_answer', payload: { choice: 'allow' } });
	});
});
