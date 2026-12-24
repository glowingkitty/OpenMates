/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=compares the name of a card, not sound
/**
 * The name of a card in /dev/timeline when the generated one is missing or cannot be read:
 * - stored but unreadable: the card shows the beginning of the first message and stays marked as a
 *   fault, so a test or the console still tells it from a chat without a name;
 * - stored but empty (the placeholder from sending, when no name was ever made): the beginning of
 *   the first message, as on the current app's start page card (its sidebar says "New chat").
 * Real stack (the answers come from the committed reply fixtures). The empty name is the server's
 * own. The unreadable one is made in this browser's own chat record; a name that is only removed
 * there cannot be tested, because the server sends it again.
 */
export {};
import type { ConsoleMessage, Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount, sendMessage, startNewChat, waitForAssistantMessage } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();
const LAPTOP = { width: 1280, height: 800 };
/** Always by day: in the evening and at night the page looks different by itself. */
const TIMELINE = '/dev/timeline?day=day';
const QUESTION = 'What is the capital of Germany?';
const QUESTION_BEGINNING = QUESTION.slice(0, 20);
/** Its recorded answer brings no name for the chat. */
const NAMELESS_QUESTION = 'Tell me one more concise fact.';
const NAMELESS_BEGINNING = NAMELESS_QUESTION.slice(0, 20);

/**
 * Changes the stored name of one chat in this browser, or forgets the chat's record so that the
 * server sends its own. Only whether a name was there comes back.
 */
async function changeStoredName(page: Page, chatId: string, how: 'damage' | 'forget'): Promise<boolean> {
	return page.evaluate(
		({ id, change }) =>
			new Promise<boolean>((resolve, reject) => {
				const open = indexedDB.open('chats_db');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction('chats', 'readwrite');
					const store = tx.objectStore('chats');
					const read = store.get(id);
					let had = false;
					read.onsuccess = () => {
						const chat = read.result;
						had = !!chat?.encrypted_title;
						if (change === 'forget') {
							store.delete(id);
							return;
						}
						if (!had) return;
						const at = Math.floor(chat.encrypted_title.length / 2);
						const other = chat.encrypted_title[at] === 'A' ? 'B' : 'A';
						chat.encrypted_title = chat.encrypted_title.slice(0, at) + other + chat.encrypted_title.slice(at + 1);
						store.put(chat);
					};
					tx.oncomplete = () => {
						db.close();
						resolve(had);
					};
					tx.onerror = () => {
						db.close();
						reject(tx.error);
					};
				};
			}),
		{ id: chatId, change: how }
	);
}

async function shoot(page: Page, testInfo: TestInfo, file: string): Promise<void> {
	const path = testInfo.outputPath(`${file}.png`);
	await page.screenshot({ path });
	await testInfo.attach(`${file}.png`, { path, contentType: 'image/png' });
}

/** Every question gets a chat of its own; words typed on the timeline go on with the one conversation. */
async function askInNewChat(page: Page, text: string, recording: string): Promise<void> {
	await page.goto('/');
	await startNewChat(page);
	const testMockMarker = withMockMarker('', recording).trim();
	await sendMessage(page, text, undefined, undefined, 'card-name', { testMockMarker });
	await waitForAssistantMessage(page, { which: 'last', timeout: 60_000 });
}

// contract-test: tooling
test('a card without a readable name: the first message stands in, a fault stays marked', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const causes: string[] = [];
	page.on('console', (message: ConsoleMessage) => {
		if (message.text().includes('cards without a name')) causes.push(message.text());
	});
	await page.setViewportSize(LAPTOP);
	await loginToTestAccount(page);
	await askInNewChat(page, QUESTION, 'chat_flow_capital');
	await page.goto(TIMELINE);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

	const named = page.locator('[data-testid="tl-card"][data-state="done"]').filter({ hasText: 'Capital of Germany' });
	await expect(named.first()).toBeVisible({ timeout: 120_000 });
	const id = await named.first().getAttribute('data-card-id');
	if (!id) throw new Error('the card has no chat id');
	const card = page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`);
	const name = card.locator('h3');

	await test.step('a stored name that cannot be read is marked, and the first message stands in', async () => {
		expect(await changeStoredName(page, id, 'damage')).toBe(true);
		await page.reload();
		await expect(card).toHaveAttribute('data-name-unread', '', { timeout: 60_000 });
		await expect(name).toContainText(QUESTION_BEGINNING);
		await expect
			.poll(() => causes.filter((line) => line.includes('unreadable 1') && line.includes('1 x decryption failed')).length)
			.toBeGreaterThan(0);
		await shoot(page, testInfo, 'unreadable-in-timeline');
	});

	await test.step('an empty stored name reads as on the start page', async () => {
		await askInNewChat(page, NAMELESS_QUESTION, 'manual_follow_up_hides_suggestions');
		await page.goto(TIMELINE);
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		const sent = page
			.locator('[data-testid="tl-card"][data-state="done"]')
			.filter({ hasText: NAMELESS_BEGINNING });
		await expect(sent.first()).toBeVisible({ timeout: 120_000 });
		const emptyId = await sent.first().getAttribute('data-card-id');
		if (!emptyId) throw new Error('the card without a name has no chat id');
		await changeStoredName(page, emptyId, 'forget');
		await page.reload();
		const empty = page.locator(`[data-testid="tl-card"][data-card-id="${emptyId}"]`);
		await expect(empty.locator('h3')).toContainText(NAMELESS_BEGINNING, { timeout: 60_000 });
		// Proves that this chat really has the empty stored name, not none at all.
		await expect
			.poll(
				() => causes.filter((line) => line.includes('empty 1') && line.includes('1 x stored name is empty')).length
			)
			.toBeGreaterThan(0);
		await expect(empty).not.toHaveAttribute('data-name-unread');
		// The console line holds counts only: no chat id, no name, no message text.
		for (const secret of [id.slice(0, 8), emptyId.slice(0, 8), QUESTION_BEGINNING, NAMELESS_BEGINNING, 'Capital of Germany']) {
			expect(causes.filter((line) => line.includes(secret))).toEqual([]);
		}
		await shoot(page, testInfo, 'empty-name-in-timeline');

		await page.goto('/');
		const startCard = page.getByTestId('recent-chats-scroll-container');
		await expect(startCard.getByText(NAMELESS_BEGINNING).first()).toBeVisible({ timeout: 60_000 });
		// The picture also shows the sidebar, which says "New chat" for the same chat.
		const toggle = page.getByTestId('sidebar-toggle');
		if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
		await expect(page.getByTestId('chat-title').first()).toBeVisible({ timeout: 60_000 });
		await shoot(page, testInfo, 'empty-name-in-current-app');
	});
});
