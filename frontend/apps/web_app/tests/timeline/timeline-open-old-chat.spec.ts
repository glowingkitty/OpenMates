/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=reading stored text chats, no sound is played or recorded
/**
 * Opens long chats on a device that has never held them, in Safari's engine at iPhone size. The words
 * have to come from the server, and every earlier message has to come on scrolling up once, also
 * when messages share a time and when a chat is exactly one page long. The chats are stored by a
 * client beforehand; no inference runs.
 */
export {};
import type { Browser, Page } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { IPHONE, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');

const { email, password, otpKey } = getTestAccount();
const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
/** Messages of each long chat: more than the one page of thirty that opening it brings. */
const LONG = 44;

test.describe.configure({ retries: 0 });

const messages = (page: Page) => page.locator('[data-testid="tl-msg-user"], [data-testid="tl-msg-assistant"]');

/** The messages of a long chat, numbered, so that a missing one can be named. */
function numbered(title: string, count: number, at: number, perSecond?: number): FinishedChat {
	const words = (i: number): string => `No. ${i} of ${title}. Take your time, check it once more, and only then go on.`;
	return {
		id: randomUUID(), title, icon: 'book-open', category: 'general_knowledge', at, embeds: [], perSecond,
		question: words(1), answer: words(count),
		between: Array.from({ length: count - 2 }, (_, i) => ({ role: i % 2 ? ('user' as const) : ('assistant' as const), content: words(i + 2) }))
	};
}

// contract-test: tooling
test('timeline: which messages of an old chat are missing after scrolling up', async (
	{ page: first }: { page: Page }
) => {
	test.setTimeout(16 * 60_000);
	/** Everything seen, shown with the result: the run's own output is lost when it takes too long. */
	const notes: string[] = [];
	const note = (line: string): void => void notes.push(line);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(first);
	const now = Math.floor(Date.now() / 1000);
	const start = now - 9000;
	const chats = [
		numbered('Plain', LONG, start + LONG),
		// Four messages share each second, so the border of a page falls inside such a group.
		numbered('Equal times', LONG, start + LONG, 4),
		numbered('One full page', 30, start + LONG),
		numbered('One page and one', 31, start + LONG)
	];
	const younger: FinishedChat[] = Array.from({ length: 6 }, (_, i) => numbered(`Short ${i + 1}`, 2, now - 8000 + i * 30));
	await storeFinishedChats(first, [...chats, ...younger]);

	// Both engines at once can fill the test machine's memory, and the run is lost without a result.
	await first.goto('about:blank');
	const browser: Browser = await launchWebkit();
	const missing: Record<string, number[]> = {};
	/** Chats that needed a second scroll: a reader would have met a gap. */
	const stalled: string[] = [];
	try {
		for (const chat of chats) {
			const total = (chat.between?.length ?? 0) + 2;
			const { page }: { page: Page } = await signedInDevice(browser, IPHONE);
			page.on('console', (m: { type(): string; text(): string }) => {
				if (/timeline|RustCore|chat\]/.test(m.text())) note(`[${chat.title}] page says: ${m.text().slice(0, 200)}`);
			});
			page.on('request', (request) => {
				if (request.url().includes(chat.id) && request.url().includes('/messages/window')) note(`[${chat.title}] asks ${request.url().split('?')[1]}`);
			});
			page.on('response', async (response) => {
				const url = new URL(response.url());
				if (!url.pathname.includes(chat.id) || !url.pathname.endsWith('/messages/window')) return;
				const ask = `${url.searchParams.get('direction')} limit=${url.searchParams.get('limit')} before=${Number(url.searchParams.get('before_timestamp') ?? 0) - start} id=${(url.searchParams.get('before_message_id') ?? '').slice(0, 4)}`;
				try {
					const body = await response.json();
					const rows = (body.messages ?? []).map((raw: unknown) => {
						const row = typeof raw === 'string' ? JSON.parse(raw) : raw;
						return `${row.created_at - start}/${String(row.client_message_id ?? row.message_id ?? row.id).slice(0, 4)}`;
					});
					note(`[${chat.title}] ${response.status()} ${ask} -> ${rows.length} more=${body.has_more_before} ${rows.join(' ')}`);
				} catch (error) {
					note(`[${chat.title}] ${response.status()} ${ask} -> unreadable ${String(error).slice(0, 80)}`);
				}
			});
			const shown = (): Promise<number[]> =>
				messages(page).evaluateAll((els: Element[]) => els.map((el) => Number(/No\. (\d+) of/.exec(el.textContent ?? '')?.[1] ?? 0)));
			const state = async (when: string): Promise<void> => {
				const at = await page.getByTestId('tl-chat-thread').evaluate((el: Element) => `top=${Math.round(el.scrollTop)} height=${el.scrollHeight}/${el.clientHeight} rust=${document.documentElement.dataset.rustCoreHistory}`);
				note(`[${chat.title}] ${when}: ${at} shown=${(await shown()).join(',')}`);
			};
			// The way a user comes to it: the timeline first, whose cards read a few messages.
			await page.goto(`${BASE}/dev/timeline?day=day`);
			await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
			await page.goto(`${BASE}/dev/timeline?day=day&card=${chat.id}&mode=chat`);
			await expect(messages(page).first()).toBeVisible({ timeout: 60_000 });
			await state('opened');
			try {
				await expect
					.poll(async () => {
						await page.getByTestId('tl-chat-thread').evaluate(async (el: Element) => {
							for (let step = 0; step < 12 && el.scrollTop > 0; step++) {
								el.scrollTop -= 400;
								await new Promise((next) => requestAnimationFrame(next));
							}
						});
						return messages(page).count();
					}, { timeout: 40_000 })
					.toBe(total);
			} catch {
				stalled.push(chat.title);
				await state('stopped');
				// Down and up again, as a reader would: tells a missed request from a lost message.
				await page.getByTestId('tl-chat-thread').evaluate(async (el: Element) => {
					el.scrollTop = 900;
					await new Promise((next) => setTimeout(next, 300));
					for (let step = 0; step < 80 && el.scrollTop > 0; step++) {
						el.scrollTop -= 100;
						await new Promise((next) => requestAnimationFrame(next));
					}
					await new Promise((next) => setTimeout(next, 4000));
				});
			}
			await state('end');
			// A message far from the screen is not drawn yet, so the whole chat is read from top to bottom.
			const read = new Set<number>();
			for (let screen = 0; screen < 30; screen++) {
				for (const n of await shown()) read.add(n);
				const more = await page.getByTestId('tl-chat-thread').evaluate(async (el: Element) => {
					const at = el.scrollTop;
					el.scrollTop += el.clientHeight * 0.8;
					await new Promise((next) => setTimeout(next, 250));
					return el.scrollTop > at;
				});
				if (!more) break;
			}
			for (const n of await shown()) read.add(n);
			read.delete(0);
			const here = [...read];
			const gone = Array.from({ length: total }, (_, i) => i + 1).filter((n) => !here.includes(n));
			if (gone.length || here.length !== total) missing[chat.title] = gone;
			await page.context().close();
		}
	} finally {
		await browser.close();
	}
	expect(missing, `numbers of the missing messages by chat\n${notes.join('\n')}`).toEqual({});
	expect(stalled, `chats that did not load completely on the first way up\n${notes.join('\n')}`).toEqual([]);
});
