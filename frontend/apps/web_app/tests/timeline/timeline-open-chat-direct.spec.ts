/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
/**
 * Words typed or dictated in an open chat go into exactly that chat, word for word, also when they
 * name another card; the chat stays open and the other card does not change. Words typed on the
 * timeline go into none of these chats and get a card of their own. The person has not agreed to
 * the orchestrator here (it cannot be asked yet); the same with the yes given is covered by
 * lib/conversation/openChatDirect.test.ts. Real signed-in account, real stack. The microphone is
 * Chromium's fake one and the speech-to-text answer is replaced at the socket.
 */
export {};
import type { Locator, Page, TestInfo } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test: auditedTest, expect } = require('../helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('../helpers/proof-audio');
const { installRealtimeTranscriptionMock } = require('../helpers/realtime-transcription-mock');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs() }, permissions: ['microphone'] });

const { email, password, otpKey } = getTestAccount();
const SENT_MS = 90_000;
const TYPED = 'Back to Einstein in Bern, when was he born?';
const SAID = 'What about Einstein in Bern';
const ELSEWHERE = 'Einstein in Bern, which year was that?';

const chatOf = (title: string, question: string, answer: string, ago: number): FinishedChat => ({
	id: randomUUID(), title, question, answer, icon: 'file-text', category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - ago, embeds: []
});

// contract-test: supporting surface=gui.web assertions=conversation-routing.target.open-card
test('words in an open chat go into that chat', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await installRealtimeTranscriptionMock(page, { liveDelta: 'what about', transcript: SAID, correctedTranscript: SAID });

	const moon = chatOf('Size of the moon', 'How large is the moon?', 'About a quarter of the earth.', 900);
	const einstein = chatOf('Einstein in Bern', 'Where did he work?', 'At the patent office.', 1800);
	await page.setViewportSize({ width: 390, height: 844 });
	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	await helper.goto('/dev/timeline?day=day');
	await expect(helper.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(helper, [moon, einstein]);
	await helper.close();

	const field = page.getByTestId('tl-field');
	const messages = page.getByTestId('tl-msg-user');
	const message = (words: string): Locator => messages.filter({ hasText: words });
	const open = async (chat: FinishedChat): Promise<void> => {
		await page.goto(`/dev/timeline?day=day&card=${chat.id}&mode=chat`);
		await expect(message(chat.question)).toBeVisible({ timeout: SENT_MS });
	};
	const openField = async (): Promise<void> => {
		if (!(await field.isVisible())) await page.getByTestId('tl-type').click();
		await expect(field).toBeFocused();
	};
	const stillOpen = (): Promise<void> => expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', moon.id);
	const shot = async (name: string): Promise<void> => testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });

	await open(moon);

	await test.step('typed words that name the other card', async () => {
		await openField();
		await page.keyboard.insertText(withMockMarker(TYPED, 'chat_flow_capital', 'instant'));
		await page.getByTestId('tl-send').click();
		await expect(message(TYPED)).toBeVisible({ timeout: SENT_MS });
		await expect(page.getByTestId('tl-answer-bubble')).toHaveCount(2, { timeout: SENT_MS });
		await stillOpen();
		await shot('typed');
	});

	await test.step('dictated words that name the other card', async () => {
		await openField();
		await page.getByTestId('tl-dictate').click();
		await expect(field).toContainText('what about', { timeout: 30_000, ignoreCase: true });
		await page.getByTestId('tl-send').click();
		await expect(message(SAID)).toBeVisible({ timeout: SENT_MS });
		await stillOpen();
		await shot('dictated');
	});

	await test.step('the other chat is unchanged, and this one keeps both', async () => {
		await open(einstein);
		await expect(messages).toHaveCount(1);
		await open(moon);
		await expect(message(TYPED)).toBeVisible({ timeout: SENT_MS });
		await expect(message(SAID)).toBeVisible();
		await expect(messages).toHaveCount(3);
	});

	await test.step('on the timeline the same kind of words go into neither chat', async () => {
		await page.goto('/dev/timeline?day=day');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		await openField();
		await page.keyboard.insertText(withMockMarker(ELSEWHERE, 'chat_flow_capital', 'instant'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-card').filter({ hasText: ELSEWHERE }).first(), 'a card of its own').toBeVisible({ timeout: SENT_MS });
		await shot('timeline');
		for (const [chat, count] of [[einstein, 1], [moon, 3]] as const) {
			await open(chat);
			await expect(messages).toHaveCount(count);
		}
	});
});
