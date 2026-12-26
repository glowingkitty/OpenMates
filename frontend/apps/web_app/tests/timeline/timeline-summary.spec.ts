/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=the summary has no sound
/**
 * The morning and evening summary of /dev/timeline with real, encrypted chats of one account that
 * finished last night, today and before. Proves which chats each summary shows, that a chat's
 * stored summary (a note for the assistant) is never shown, that every small picture belongs to its chat and cuts no line, that a result opens its card and back returns to the same
 * place. The server gives a stored history the time of storing, so the chats' times are set in the
 * disposable test database (helpers/isolated-chat-dates.ts). Pictures of every state are attached for the comparison with
 * docs/design-concepts/timeline-2026-12/screens (morn, eve, smorn, seve, L_morn, L_eve, L_smorn).
 */
export {};
import type { Browser, Locator, Page, TestInfo } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { setChatTimes, storedChatTimes } = require('./helpers/isolated-chat-dates');

const { email, password, otpKey } = getTestAccount();
/** The second device signs in anew and has not seen the chats yet. */
const FRESH_DEVICE = declareTestState({
	auth: 'signs in again',
	browserStorage: 'fresh',
	account: 'the test account of this run',
	chat: 'only what the server brings',
	notifications: 'account defaults',
	securityReminders: 'account defaults'
});

/**
 * The page's own time zone puts its clock at 20 to 21 h, so last night and today are both over a
 * good part of the day old whenever the test runs. The clock itself is never changed.
 */
const ahead = ((20 - new Date().getUTCHours() + 36) % 24) - 12;
const zone = ahead === 0 ? 'Etc/GMT' : `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
test.use({ timezoneId: zone, actionTimeout: 15_000 });
test.describe.configure({ retries: 0 });

const HOUR = 3600;
/** Unix seconds of a clock time in the page's time zone, today or `days` earlier. */
function clock(hours: number, days = 0): number {
	const local = new Date(Date.now() + ahead * HOUR * 1000);
	const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) / 1000 - ahead * HOUR;
	return midnight + hours * HOUR - days * 24 * HOUR;
}

const chat = (title: string, icon: string, category: string, at: number, summary?: string, answer?: string): FinishedChat => ({
	id: randomUUID(), title, icon, category, at, summary, embeds: [],
	question: `Please help me with this: ${title}`, answer: answer ?? `Here is what I found for "${title}".`
});
const NIGHT = [
	chat('Train times to Hamburg', 'train', 'general_knowledge', clock(1), 'The user asked for trains, and the assistant named three.',
		'Take these with you:\n\n- Ticket on paper\n- Sleeping bag liner\n- Head torch\n- Warm hat\n- Water bottle\n- Snacks for the way'),
	chat('Bread for the weekend', 'cooking-pot', 'cooking_food', clock(3), 'A simple rye bread with a long rest over night. It needs four ingredients and no machine, and it stays fresh for about five days in a linen bag.'),
	chat('Balcony plants in winter', 'leaf', 'general_knowledge', clock(5), 'Heather and ivy stay green in the cold.'),
	// The first of the night by time: shown on the full screen only, and without a stored summary.
	chat('Old photos in one album', 'image', 'general_knowledge', clock(23, 1))
];
const DAY = [
	chat('Budget for the garden', 'chart-pie', 'finance', clock(10), 'The user asked about costs, and the assistant made a table.',
		'## These go together\n\n| Item | Shop | Price |\n|---|---|---|\n| Soil | Market | 20 € |\n| Seeds | Garden shop | 12 € |\n| Pots | Market | 35 € |'),
	chat('Letter to the landlord', 'file-text', 'legal_law', clock(12), 'A short and polite letter about the broken heating.'),
	chat('Spanish words for food', 'languages', 'general_knowledge', clock(15), 'Fifteen words, with one sentence each.')
];
const BEFORE = chat('Before the night', 'moon', 'general_knowledge', clock(21, 1), 'Finished before the quiet hours.');

const titles = (chats: FinishedChat[]): string[] => [...chats].sort((a, b) => b.at - a.at).map((c) => c.title);

/** Waits for a gliding view change to end: until then the page shows two states and takes no tap. */
async function glideOver(page: Page): Promise<void> {
	await expect
		.poll(() =>
			page.evaluate(
				() => document.getAnimations().filter((a) => (a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith('::view-transition')).length
			)
		)
		.toBe(0);
}

async function picture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await glideOver(page);
	await page.evaluate(() => document.fonts.ready);
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

async function open(page: Page, day: 'morning' | 'evening', theme: string): Promise<void> {
	await page.goto(`/dev/timeline?theme=${theme}&day=${day}`, { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('tl-summary-card')).toBeVisible({ timeout: 60_000 });
}

/** Lines of drawn pages that end below the picture they stand in; a table may run out of it as drawn. */
async function cutLines(within: Locator): Promise<string[]> {
	return within.getByTestId('tl-card-pic').evaluateAll((pics: Element[]) =>
		pics.flatMap((pic) => {
			const box = pic.getBoundingClientRect();
			return [...pic.querySelectorAll('.dp:not(.dp-table, .dp-code) .dp-page > *')]
				.filter((line) => {
					const at = line.getBoundingClientRect();
					return at.height > 0 && at.left < box.right && at.top < box.bottom && at.bottom > box.bottom + 0.5;
				})
				.map((line) => line.textContent ?? '');
		})
	);
}

async function readCard(page: Page): Promise<string[]> {
	return page.getByTestId('tl-summary-card').locator('li').allInnerTexts().then((all) => all.map((t) => t.trim()));
}

/** Opens the summary by its card and returns the names of the pictures that moved with it. */
async function openAndWatch(page: Page): Promise<string[]> {
	return page.evaluate(async () => {
		const seen = new Set<string>();
		const start = document.startViewTransition.bind(document);
		const names = new Promise<string[]>((resolve) => {
			document.startViewTransition = ((change: () => void) => {
				const transition = start(change);
				void transition.ready.then(() => {
					for (const a of document.getAnimations()) {
						const part = (a.effect as KeyframeEffect).pseudoElement ?? '';
						const hit = /^::view-transition-group\((sm-[^)]+)\)$/.exec(part);
						if (hit) seen.add(hit[1]);
					}
					resolve([...seen]);
				});
				return transition;
			}) as typeof document.startViewTransition;
		});
		document.querySelector<HTMLElement>('[data-testid="tl-summary-card"]')!.click();
		return names;
	});
}

// contract-test: tooling
test('morning and evening summary show the chats of the night and of the day', async ({ page: first, browser }: { page: Page; browser: Browser }, testInfo: TestInfo) => {
	test.setTimeout(14 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const all = [BEFORE, ...NIGHT, ...DAY].sort((a, b) => a.at - b.at);
	await first.setViewportSize({ width: 1280, height: 800 });
	await loginToTestAccount(first);
	await storeFinishedChats(first, all);
	await first.close();
	const wanted = Object.fromEntries(all.map((c) => [c.id, c.at]));
	const before = storedChatTimes(all.map((c) => c.id));
	console.log(`[timeline-summary] times the server kept of ${all.length}: ${all.filter((c) => before[c.id] === c.at).length}`);
	await setChatTimes(wanted);
	// setChatTimes waits for the chats, not for the jobs that store their answers: a late one would change a time again.
	await new Promise((resolve) => setTimeout(resolve, 10_000));
	expect(storedChatTimes(all.map((c) => c.id)), 'the times in the test database').toEqual(wanted);

	// A device that has not seen the chats yet reads their times from the server.
	const context = await createIsolatedBrowserContext(browser, FRESH_DEVICE, { timezoneId: zone, viewport: { width: 1280, height: 800 } });
	const page: Page = await context.newPage();
	page.setDefaultTimeout(15_000);
	const faults: string[] = [];
	page.on('pageerror', (error) => faults.push(error.message));
	await loginToTestAccount(page);

	const summary = page.getByTestId('tl-summary');
	const results = summary.getByTestId('tl-card');

	for (const device of [{ name: 'phone', width: 390, height: 844 }, { name: 'laptop', width: 1280, height: 800 }]) {
		await page.setViewportSize({ width: device.width, height: device.height });
		for (const theme of ['light', 'dark']) {
			for (const [day, chats, title] of [['morning', NIGHT, 'While you slept'], ['evening', DAY, 'Your day']] as const) {
				const label = `${day}-${device.name}-${theme}`;
				await open(page, day, theme);
				await expect.poll(() => readCard(page), { timeout: 60_000 }).toEqual(titles(chats).slice(0, 3));
				await page.getByTestId('tl-summary-card').scrollIntoViewIfNeeded();
				// As drawn: a title of 19 px, and the list begins where the title begins.
				const drawn = await page.getByTestId('tl-summary-card').evaluate((el: HTMLElement) => {
					const h = el.querySelector('h3')!;
					const words = document.createRange();
					words.selectNodeContents(h);
					return {
						size: getComputedStyle(h).fontSize,
						shift: Math.round(el.querySelector('li')!.firstElementChild!.getBoundingClientRect().left - words.getBoundingClientRect().left)
					};
				});
				expect(drawn, `${label}: the title and the list of the card`).toEqual({ size: '19px', shift: 0 });
				await expect(page.getByTestId('tl-summary-card').locator('.pic')).toHaveText([/./, /./, /./], { timeout: 30_000 });
				expect(await cutLines(page.getByTestId('tl-summary-card')), `${label}: lines cut in the pictures of the card`).toEqual([]);
				// The narrow picture shows the table itself: neither the heading above it nor the title of the chat.
				if (device.name === 'phone' && day === 'evening') {
					const table = page.getByTestId('tl-summary-card').getByTestId('tl-card-pic').nth(2);
					await expect(table).toContainText('Soil');
					await expect(table).not.toContainText(/Budget|These go together/);
				}
				await picture(page, testInfo, `card-${label}`);

				// The three pictures of the card move to their places on the full screen.
				const moved = await openAndWatch(page);
				expect(moved.sort(), `${label}: the pictures that move`).toEqual(
					[...chats].sort((a, b) => b.at - a.at).slice(0, 3).map((c) => `sm-${c.id}`).sort()
				);
				await expect(summary.getByRole('heading', { level: 1 })).toHaveText(title);
				await expect(results.locator('b')).toHaveText(titles(chats));
				// The stored summary is a note for the assistant: no word of it is on the screen.
				for (const c of chats.filter((x) => x.summary)) await expect(summary).not.toContainText(c.summary!);
				expect(await cutLines(summary), `${label}: lines cut in the pictures of the summary`).toEqual([]);
				const cutTitles = await results.locator('b').evaluateAll((els: Element[]) => els.filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent));
				expect(cutTitles, `${label}: titles that are cut`).toEqual([]);
				// Every one of these chats ends with an answer.
				await expect(summary.getByTestId('tl-summary-tick')).toHaveCount(chats.length);
				await expect(page.getByTestId('tl-summary-when')).toHaveText(day === 'morning' ? '22:30 to 7:30' : /^[A-Z][a-z]+day, \d{1,2} [A-Z][a-z]+$/);
				// No question is stored for these chats, so nothing may speak of one.
				await expect(page.getByTestId('tl-summary-to-questions')).toHaveCount(0);
				expect(await summary.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth), `${label}: nothing is cut off at the side`).toBe(true);
				// One even ground behind the summary and the buttons below it.
				expect(
					await page.getByTestId('tl-ready').evaluate((el: Element) => {
						const over = getComputedStyle(el.querySelector('.stage > .over')!);
						const root = getComputedStyle(el);
						return root.backgroundImage === 'none' && root.backgroundColor === over.backgroundColor;
					}),
					`${label}: one ground`
				).toBe(true);
				await picture(page, testInfo, `summary-${label}`);

				// A result opens its card, back returns to the summary at the same place.
				const last = results.last();
				await last.scrollIntoViewIfNeeded();
				const place = await page.getByTestId('tl-summary-scroll').evaluate((el: HTMLElement) => el.scrollTop);
				const opened = await last.getAttribute('data-card-id');
				await last.click();
				await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', opened!);
				await glideOver(page);
				await page.getByTestId('tl-back').click();
				await expect(summary).toBeVisible();
				await glideOver(page);
				expect(await page.getByTestId('tl-summary-scroll').evaluate((el: HTMLElement) => el.scrollTop), `${label}: the same place`).toBe(place);
				await picture(page, testInfo, `back-${label}`);
				await page.getByTestId('tl-summary-back').click();
				await expect(summary).toHaveCount(0);
				await expect(page.getByTestId('tl-summary-card')).toBeVisible();
				await glideOver(page);
			}
		}
	}
	expect(faults, 'errors in the page').toEqual([]);
	await context.close();
});
