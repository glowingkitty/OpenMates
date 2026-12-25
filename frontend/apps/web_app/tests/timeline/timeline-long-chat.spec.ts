/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=stored chats only, no sound is played or recorded
/**
 * A chat longer than one page of messages opens at its newest answer. Scrolling back brings every
 * earlier message once and in its order, up to the first question, on the phone and on the laptop,
 * also after the page was loaded again, when the device holds only a loose older piece of the chat,
 * and in a browser that never held it. Real signed-in account, real stack; a client stores the
 * chat beforehand. The attached list tells how many messages each page of the server had.
 */
export {};
import type { Browser, Page, Response, TestInfo } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const PHONE = ['phone', 390, 844] as const;
const LAPTOP = ['laptop', 1280, 800] as const;
/** 64 messages: more than two pages of the server. */
const PAIRS = 31;
const FRESH_BROWSER = declareTestState({
	auth: 'isolated-provisioned-account',
	browserStorage: 'fresh',
	account: 'the same test account, signed in anew',
	chat: 'the stored long chat, read from the server only',
	notifications: 'default',
	securityReminders: 'default'
});

// contract-test: tooling
test('every message of a long chat is there when scrolling back', async ({ page, browser }: { page: Page; browser: Browser }, testInfo: TestInfo) => {
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);

	const between: NonNullable<FinishedChat['between']> = [{ role: 'assistant', content: 'Reply 0 of the long talk.' }];
	for (let i = 1; i < PAIRS; i++) between.push({ role: 'user', content: `Ask ${i} of the long talk.` }, { role: 'assistant', content: `Reply ${i} of the long talk.` });
	between.push({ role: 'user', content: `Ask ${PAIRS} of the long talk.` });
	const chat: FinishedChat = {
		id: randomUUID(), title: 'A long talk', question: 'Ask 0 of the long talk.', answer: `Reply ${PAIRS} of the long talk.`, icon: 'file-text',
		category: 'general_knowledge', at: Math.floor(Date.now() / 1000) - 900, embeds: [], between
	};
	const all = Array.from({ length: PAIRS + 1 }, (_, i) => [`Ask ${i}`, `Reply ${i}`]).flat();

	await page.setViewportSize({ width: 390, height: 844 });
	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	await helper.goto('/dev/timeline?day=day');
	await expect(helper.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(helper, [chat]);
	await helper.close();

	const readWhole = async (view: Page, name: string, [device, width, height]: typeof PHONE | typeof LAPTOP): Promise<void> => {
		const pages: string[] = [];
		const note = async (response: Response): Promise<void> => {
			if (!response.url().includes('/messages/window')) return;
			const asked = new URL(response.url()).searchParams;
			const body = await response.json().catch(() => undefined);
			pages.push(`${asked.get('direction')} limit=${asked.get('limit')} status=${response.status()} messages=${body?.messages?.length} more=${body?.has_more_before}`);
		};
		const thread = view.getByTestId('tl-chat-thread');
		const messages = thread.locator('[data-testid="tl-msg-user"], [data-testid="tl-answer-bubble"]');
		/** The messages in the chat, by the words that count them. */
		const shown = async (): Promise<string[]> => ((await thread.textContent()) ?? '').match(/(?:Ask|Reply) \d+(?= of the long talk)/g) ?? [];

		await test.step(`the whole chat, ${device}, ${name}`, async () => {
			view.on('response', note);
			await view.setViewportSize({ width, height });
			await view.goto(`/dev/timeline?day=day&card=${chat.id}&mode=chat`);
			await expect(view.getByText(`Reply ${PAIRS} of the long talk.`).last()).toBeInViewport({ timeout: 90_000 });
			const steps: string[] = [];
			try {
				await expect(async () => {
					await thread.evaluate((node: Element) => (node.scrollTop = 0));
					const bubbles = await messages.count();
					steps.push(`${bubbles} messages`);
					expect(bubbles, 'every message has come').toBe(all.length);
				}).toPass({ timeout: 90_000, intervals: [1_000] });
				// A message draws its words when it comes on screen: the whole chat is looked through, half a screen at a time.
				const seen: string[] = [];
				for (let from = 0; from <= (await thread.evaluate((node: Element) => node.scrollHeight - node.clientHeight / 2)); from += height / 3) {
					await thread.evaluate((node: Element, top: number) => (node.scrollTop = top), from);
					await expect(async () => {
						const inView = await messages.evaluateAll((all: HTMLElement[]) => {
							const here = all.filter((m) => { const at = m.getBoundingClientRect(); return at.bottom > 80 && at.top < window.innerHeight - 160; });
							return here.map((m) => /(?:Ask|Reply) \d+(?= of the long talk)/.exec(m.textContent ?? '')?.[0] ?? '');
						});
						expect(inView, 'no message on the screen is empty').not.toContain('');
						for (const words of inView) if (!seen.includes(words)) seen.push(words);
					}).toPass({ timeout: 10_000, intervals: [50, 100, 250] });
				}
				expect(seen, 'every message in its order').toEqual(all);
				expect(await shown(), 'every message once').toEqual(all);
			} finally {
				const last = await shown();
				const lines = ['pages of the server:', ...pages, 'shown after each scroll:', ...steps, `missing: ${all.filter((m) => !last.includes(m)).join(', ')}`];
				await testInfo.attach(`long-chat-${device}-${name}.txt`, { body: lines.join('\n'), contentType: 'text/plain' });
				await testInfo.attach(`long-chat-${device}-${name}.png`, { body: await view.screenshot(), contentType: 'image/png' });
				view.off('response', note);
			}
			await thread.evaluate((node: Element) => (node.scrollTop = 0));
			await expect(view.getByText('Ask 0 of the long talk.')).toBeInViewport();
		});
	};

	await readWhole(page, 'first', PHONE);
	await readWhole(page, 'again', LAPTOP);

	const left = await page.evaluate(
		(chatId: string) =>
			new Promise<number>((resolve, reject) => {
				const open = indexedDB.open('chats_db');
				open.onerror = () => reject(open.error);
				open.onsuccess = () => {
					const name = open.result.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages';
					if (!open.result.objectStoreNames.contains(name)) return reject(new Error('This device has no store of messages'));
					const change = open.result.transaction(name, 'readwrite');
					const store = change.objectStore(name);
					const read = store.index('chat_id').getAll(chatId);
					let kept = 0;
					read.onsuccess = () => {
						const rows = (read.result as { message_id: string; created_at: number }[]).sort((a, b) => a.created_at - b.created_at);
						for (const row of rows.slice(15)) store.delete(row.message_id);
						kept = Math.min(rows.length, 15);
					};
					change.oncomplete = () => { open.result.close(); resolve(kept); };
					change.onerror = change.onabort = () => reject(change.error ?? new Error('The messages could not be taken away'));
				};
			}),
		chat.id
	);
	expect(left, 'only the start of the chat is left on this device').toBe(15);
	await readWhole(page, 'loose-piece', PHONE);

	const other = await createIsolatedBrowserContext(browser, FRESH_BROWSER, { viewport: { width: 390, height: 844 } });
	try {
		const fresh = await other.newPage();
		await loginToTestAccount(fresh);
		await readWhole(fresh, 'fresh-browser', PHONE);
		await readWhole(fresh, 'fresh-browser-again', LAPTOP);
	} finally {
		await other.close();
	}
});
