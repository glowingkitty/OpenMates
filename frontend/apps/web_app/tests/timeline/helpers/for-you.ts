/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
/**
 * Timeline interface (/dev/timeline): the ideas to ask under "For you", in Safari's engine at
 * iPhone or laptop size, one test each: both in one run came close to the memory of a test machine.
 * They come with the second chat; before that the questions of the first screen stand there.
 * Small cards in the normal grid directly below what stands above (two columns and four ideas, or
 * four columns and eight), each with a picture and the whole question in
 * at most two lines. Two quick taps on an idea start exactly one chat, which stands large under Now;
 * the idea leaves and the next one takes its place, also after a reload.
 * Not checked: an own suggestion of the account and a refused send.
 */
import type { Browser, Locator, Page } from '@playwright/test';

const { test, expect } = require('../../helpers/cookie-audit');
const { getTestAccount } = require('../../signup-flow-helpers');
const { skipWithoutCredentials } = require('../../helpers/env-guard');
const { attachShot, openTimeline } = require('./shoot-state');
const { loginToTestAccount } = require('../../helpers/chat-test-helpers');
const { seedShortTalk } = require('./seed-short-talk');
const { launchWebkit, signedInDevice } = require('./webkit-devices');

const { email, password, otpKey } = getTestAccount();
const IDEAS = '[data-testid="tl-idea"]';

const idsOf = (cards: Locator): Promise<string[]> =>
	cards.evaluateAll((found: Element[]) => found.map((card) => card.getAttribute('data-card-id') ?? ''));

/** Left edge, right edge and rows of the text of every idea, as drawn. */
const drawn = (page: Page): Promise<{ left: number; right: number; cut: string; lines: number; type: string }[]> =>
	page.locator(IDEAS).evaluateAll((cards: Element[]) =>
		cards.map((card) => {
			const box = card.getBoundingClientRect();
			const title = card.querySelector('h3');
			if (!title) throw new Error('An idea has no question.');
			const lines = Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight));
			return { left: Math.round(box.left), right: Math.round(box.right), cut: title.scrollHeight > title.clientHeight + 1 ? `${title.textContent} (${title.scrollHeight} of ${title.clientHeight} px, card ${box.width} px)` : '', lines, type: `${getComputedStyle(title).fontSize} ${getComputedStyle(title).fontWeight}` };
		})
	);

type Device = { name: string; width: number; height: number };

/** Stores two chats with `page`, signs in at the size of `device` and goes through the ideas: `count` of them in `columns` columns. */
export async function askIdeas(seeder: Page, device: Device, count: number, columns: number): Promise<void> {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(seeder);
	await seedShortTalk(seeder);
	await seedShortTalk(seeder);
	const safari: Browser = await launchWebkit();
	try {
		const { page }: { page: Page } = await signedInDevice(safari, device);
		const errors: string[] = [];
		/** From leaving a page until the next one has arrived. Safari's engine reports the requests that this cuts off
		 *  as errors: they are listed, not judged. At any other time the same words count as an error. */
		let leaving = false;
		page.on('domcontentloaded', () => (leaving = false));
		page.on('pageerror', (error) => {
			const cutOff = leaving && / due to access control checks\.?$/.test(error.message.trim());
			if (cutOff) console.log(`[for-you] cut off by leaving: ${error.message}`);
			else errors.push(String(error).slice(0, 300));
		});
		const open = (theme: string): Promise<void> => {
			leaving = true;
			return openTimeline(page, `day=day&theme=${theme}`, 'tl-ready');
		};
		const ideas = page.locator(IDEAS);

		await test.step(`${count} ideas stand in ${columns} columns, ${device.name}`, async () => {
			for (const theme of ['dark', 'light']) {
				await open(theme);
				await expect(ideas).toHaveCount(count, { timeout: 60_000 });
				await expect(page.getByTestId('tl-starter'), 'never both').toHaveCount(0);
				await expect(page.getByTestId('tl-foryou-error')).toHaveCount(0);
				await ideas.last().scrollIntoViewIfNeeded();
				await attachShot(page, `foryou-${device.name}-${theme}`);
				const cards = await drawn(page);
				expect(new Set(cards.map((c) => c.left)).size).toBe(columns);
				for (const card of cards) {
					expect(card.right).toBeLessThanOrEqual(device.width);
					expect(card.cut, 'the whole question is readable').toBe('');
					expect(card.lines).toBeLessThanOrEqual(2);
					expect(card.type, 'size and weight of the drawing').toBe('14.5px 500');
				}
				for (const text of await ideas.allInnerTexts()) expect(text).toContain('Ask:');
				await expect(page.locator(`${IDEAS} [data-testid="tl-idea-picture"]`)).toHaveCount(count);
			}
		});

		await test.step(`two quick taps start one chat, ${device.name}`, async () => {
			const before = await idsOf(page.getByTestId('tl-card'));
			const shown = await idsOf(ideas);
			const question = (await ideas.first().innerText()).split('Ask:')[1].trim();
			await ideas.first().dblclick();
			const asked = page.locator(`${IDEAS}[data-card-id="${shown[0]}"]`);
			await expect(asked, 'the asked idea leaves').toHaveCount(0, { timeout: 60_000 });
			await expect(ideas, 'the next one takes its place').toHaveCount(count);
			expect((await idsOf(ideas)).slice(0, count - 1)).toEqual(shown.slice(1));
			const large = page.locator('[data-testid="tl-card"][data-hero="true"]');
			await expect.poll(async () => before.includes((await idsOf(large))[0] ?? before[0])).toBe(false);
			const chat = (await idsOf(large))[0];
			const started = (await idsOf(page.getByTestId('tl-card'))).filter((id) => !before.includes(id));
			expect(started, 'one chat only').toEqual([chat]);
			await attachShot(page, `foryou-${device.name}-asked`);

			await open('light');
			await expect(ideas).toHaveCount(count, { timeout: 60_000 });
			await expect(asked, 'and it stays away').toHaveCount(0);
			const again = (await idsOf(page.getByTestId('tl-card'))).filter((id) => !before.includes(id));
			expect(again, 'still one chat').toEqual([chat]);
			await large.getByTestId('tl-hero-chat').click();
			await expect(page.getByTestId('tl-card-screen')).toContainText(question, { timeout: 30_000 });
		});
		expect(errors).toEqual([]);
	} finally {
		await safari.close();
	}
}
