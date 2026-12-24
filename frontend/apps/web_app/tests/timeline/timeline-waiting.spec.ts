/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * What /dev/timeline shows while something is not there yet:
 * - a fresh answer stays large under Now, also when it was opened; after opening another card, and
 *   on the next visit, it is in its day and there is no Now;
 * - an account without a chat has no heading "Now" and no sentence about nothing;
 * - a new chat shows the question at once, never "Processing", in no painted frame. While it runs
 *   the Now card says so in words, and its title line stays empty until the chat has its name;
 * - a chat in which nothing was said (a call that ended without a word) has no card;
 * - projects that could not be loaded are loaded once more before anything is said about it, and
 *   the message has no technical words.
 * Real stack; the answer comes from the committed reply fixture. The silent chat is written into
 * this browser's own chat list, from a real chat's record without its name and messages.
 */
export {};
import type { Page, Route, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount, sendMessage, startNewChat, waitForAssistantMessage } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();
const LAPTOP = { width: 1280, height: 800 };
/** Always by day: in the evening and at night the page looks different by itself. */
const TIMELINE = '/dev/timeline?day=day';
const QUESTION = 'What is the capital of Germany?';
const SILENT_ID = '5b0f6a52-7d0e-4c61-9b1a-2f4f0c9d7e11';
const TALKED_ID = '5b0f6a52-7d0e-4c61-9b1a-2f4f0c9d7e12';

/** Notes every card with "Processing" as its title or picture, a running Now card without words for its state, and any large card with the question or a stand-in for a hidden name in its title line, in every painted frame. An answer may use the word. */
async function watchWaitingWords(page: Page): Promise<string[]> {
	const seen: string[] = [];
	await page.exposeFunction('__sawProcessing', (where: string) => void seen.push(where));
	await page.addInitScript((question: string) => {
		const report = (window as unknown as { __sawProcessing: (where: string) => void }).__sawProcessing;
		let told = false;
		let silent = false;
		let asTitle = false;
		const look = (): void => {
			const words = document.querySelector('[data-testid="tl-card"][data-hero="true"][data-state="running"] p.w');
			if (words && !silent && !words.textContent?.trim()) {
				silent = true;
				report('running, without words');
			}
			const title = document.querySelector('[data-testid="tl-card"][data-hero="true"] h3');
			const line = title?.textContent?.trim() ?? '';
			if (!asTitle && (line === question || /\[[A-Z][A-Z0-9_]*_[0-9]/.test(line))) {
				asTitle = true;
				report('the question or a stand-in as the title');
			}
			for (const el of document.querySelectorAll('[data-testid="tl-card"]')) {
				const texts = [...el.querySelectorAll('*')].filter((part) => part.childElementCount === 0);
				if (told || !texts.some((part) => /^\s*Processing\W*$/i.test(part.textContent ?? ''))) continue;
				told = true;
				report(el.getAttribute('data-state') ?? 'card');
			}
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	}, QUESTION);
	return seen;
}

/**
 * Copies a chat's record as one without a name that counts so many messages, and tells the page
 * that its chats changed. Without a reload: the sync would take the made-up chat away again.
 */
async function writeNamelessChat(page: Page, fromId: string, silentId: string, messages: number): Promise<void> {
	await page.evaluate(
		({ from, to, count }) =>
			new Promise<void>((resolve, reject) => {
				const open = indexedDB.open('chats_db');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const db = open.result;
					const tx = db.transaction('chats', 'readwrite');
					const store = tx.objectStore('chats');
					store.get(from).onsuccess = (event) => {
						const chat = { ...(event.target as IDBRequest).result, chat_id: to, messages_v: count, title_v: 0 };
						for (const key of ['title', 'encrypted_title', 'encrypted_icon', 'encrypted_category', 'encrypted_draft_md', 'encrypted_card_meta']) {
							delete chat[key];
						}
						const now = Math.floor(Date.now() / 1000);
						Object.assign(chat, { created_at: now, updated_at: now, last_edited_overall_timestamp: now });
						store.put(chat);
					};
					tx.oncomplete = () => {
						db.close();
						window.dispatchEvent(new CustomEvent('localChatListChanged'));
						resolve();
					};
					tx.onerror = () => {
						db.close();
						reject(tx.error);
					};
				};
			}),
		{ from: fromId, to: silentId, count: messages }
	);
}

async function shoot(page: Page, testInfo: TestInfo, file: string): Promise<void> {
	const path = testInfo.outputPath(`${file}.png`);
	await page.screenshot({ path });
	await testInfo.attach(`${file}.png`, { path, contentType: 'image/png' });
}

// contract-test: tooling
test('timeline: while something is not there yet', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const processing = await watchWaitingWords(page);
	await page.setViewportSize(LAPTOP);
	await loginToTestAccount(page);
	const card = (id: string) => page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`);
	let chatId = '';

	await test.step('a typed first message has its card at once, with the question', async () => {
		const context = page.context();
		await page.goto(TIMELINE);
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		// An account without a chat: no heading "Now" and no sentence about nothing.
		const now = page.locator('[data-testid="tl-scroll"] h2.nowh').first();
		await expect(page.getByTestId('tl-card')).toHaveCount(0);
		await expect(now).toHaveText('');
		await expect(page.getByText(/Nothing is running/)).toHaveCount(0);
		await shoot(page, testInfo, 'nothing-yet');
		const composer = await context.newPage();
		await composer.goto('/');
		await installE2EServerContentOverrideGate(composer, 'timeline-waiting');
		await startNewChat(composer);
		const testMockMarker = withMockMarker('', 'chat_flow_capital').trim();
		await sendMessage(composer, QUESTION, undefined, undefined, 'waiting', { testMockMarker });
		const asked = page.getByTestId('tl-card').filter({ hasText: /capital of Germany/i });
		await expect(asked.first()).toBeVisible({ timeout: 15_000 });
		await expect(now).toHaveText(/Now/);
		await shoot(page, testInfo, 'new-chat');
		await waitForAssistantMessage(composer, { which: 'last', timeout: 60_000 });
		await composer.close();
		chatId = (await asked.first().getAttribute('data-card-id')) ?? '';
		expect(chatId).not.toBe('');
	});

	await test.step('a chat in which nothing was said has no card', async () => {
		await writeNamelessChat(page, chatId, SILENT_ID, 0);
		// Written after it, with one message counted: once its card is there, both were read.
		await writeNamelessChat(page, chatId, TALKED_ID, 1);
		await expect(card(TALKED_ID)).toBeVisible({ timeout: 30_000 });
		await expect(card(SILENT_ID)).toHaveCount(0);
		await shoot(page, testInfo, 'silent-chat');
		// The same record with one message counted gets its card: it was left out for being silent.
		await writeNamelessChat(page, chatId, SILENT_ID, 1);
		await expect(card(SILENT_ID)).toBeVisible({ timeout: 30_000 });
	});

	await test.step('a fresh answer stays large until the person moves on', async () => {
		const now = page.locator('[data-testid="tl-scroll"] h2.nowh').first();
		const look = async (id: string): Promise<void> => {
			await card(id).getByTestId('tl-card-pic').first().click();
			await expect(page.getByTestId('tl-card-screen')).toBeVisible();
			await page.getByTestId('tl-back').click();
			await expect(page.getByTestId('tl-card-screen')).toBeHidden();
		};
		await page.goto(TIMELINE);
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		await expect(card(chatId)).toBeVisible();
		await expect(card(chatId), 'done before this visit').not.toHaveAttribute('data-hero', 'true');
		await expect(now).toHaveText('');
		// The list rests at its lower end: no button to a place it is already at.
		await expect(page.getByTestId('tl-jump-now')).not.toHaveClass(/\bon\b/);
		await shoot(page, testInfo, 'next-visit');

		const composer = await page.context().newPage();
		await composer.goto('/');
		await installE2EServerContentOverrideGate(composer, 'timeline-waiting');
		await startNewChat(composer);
		await sendMessage(composer, QUESTION, undefined, undefined, 'fresh', { testMockMarker: withMockMarker('', 'chat_flow_capital').trim() });
		const large = page.locator('[data-testid="tl-card"][data-hero="true"]');
		await expect(large).toHaveCount(1, { timeout: 15_000 });
		await waitForAssistantMessage(composer, { which: 'last', timeout: 60_000 });
		await expect(large).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
		await composer.close();
		const freshId = (await large.getAttribute('data-card-id')) ?? '';
		expect(freshId).not.toBe(chatId);
		await expect(now).toHaveText(/Now/);
		await shoot(page, testInfo, 'fresh-answer');
		await look(freshId);
		await expect(card(freshId), 'after it was opened itself').toHaveAttribute('data-hero', 'true');
		await look(chatId);
		await expect(large, 'after another card was opened').toHaveCount(0);
		await expect(card(freshId)).toHaveCount(1);
		await expect(now).toHaveText('');
		await shoot(page, testInfo, 'moved-on');
	});

	const projects = /\/v1\/projects(\?.*)?$/;
	const retry = page.getByTestId('tl-projects-retry');

	await test.step('projects that fail once are loaded again without a word', async () => {
		let refused = 0;
		let answered = 0;
		await page.route(projects, (route: Route) => {
			if (route.request().method() !== 'GET') return route.continue();
			if (refused > 0) answered += 1;
			else refused += 1;
			return answered > 0 ? route.continue() : route.abort('failed');
		});
		await page.reload();
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
		await expect.poll(() => refused).toBe(1);
		await expect(retry).toHaveCount(0);
		await expect.poll(() => answered, { timeout: 30_000 }).toBeGreaterThan(0);
		await expect(retry).toHaveCount(0);
		await page.unroute(projects);
	});

	await test.step('projects that keep failing are said in plain words', async () => {
		await page.route(projects, (route: Route) =>
			route.request().method() === 'GET' ? route.abort('failed') : route.continue()
		);
		await page.reload();
		await expect(retry).toBeVisible({ timeout: 60_000 });
		await expect(page.getByTestId('tl-projects-error')).toHaveText(/^\s*Projects could not be loaded\.\s*Try again\s*$/);
		await shoot(page, testInfo, 'projects-failed');
		await page.unroute(projects);
		await retry.click();
		await expect(retry).toHaveCount(0, { timeout: 30_000 });
	});

	expect(processing, 'a card said "Processing", or not what it does').toEqual([]);
});
