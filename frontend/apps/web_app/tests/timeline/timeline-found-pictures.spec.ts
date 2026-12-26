/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * What an answer found is its picture: flights, videos, a recipe, a place and dates, each drawn by
 * its template on the card in the timeline, large after a press on the card, and above the answer in
 * the chat. The results are the stored ones of published example chats; nothing is searched, and a
 * device that signs in afterwards makes the pictures itself. On the next visit they are there again.
 */
export {};
import type { Locator, Page, TestInfo } from '@playwright/test';
import type { FoundChat } from './helpers/seed-found-answers';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('../helpers/chat-test-helpers');
const { seedFoundAnswers } = require('./helpers/seed-found-answers');
const { settled } = require('./helpers/settled');

// The seeded account can be filled only once.
test.describe.configure({ retries: 0 });

const { email, password, otpKey } = getTestAccount();
const DEVICES = [
	['phone', { width: 390, height: 844 }],
	['ipad', { width: 820, height: 1180 }],
	['laptop', { width: 1440, height: 900 }]
] as const;
const freshDevice = declareTestState({
	auth: 'fresh login with the same test account',
	browserStorage: 'fresh',
	account: 'disposable isolated test account',
	chat: 'five finished chats with stored results, already saved on the server',
	notifications: 'none',
	securityReminders: 'none'
});

const cardOf = (page: Page, id: string): Locator => page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first();
const drawnIn = (place: Locator, template: string, size: string): Locator =>
	place.locator(`[data-testid="tl-info"][data-template="${template}"]${size ? `[data-size="${size}"]` : ''}`);

async function openTimeline(page: Page): Promise<void> {
	await page.goto('/dev/timeline?day=day');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
}

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: nothing is wider than the screen`).toBe(true);
	await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });
}

/** No text of the picture is cut off at a side, above or below, or drawn over the edge of the picture. */
async function expectWordsInside(picture: Locator, name: string): Promise<void> {
	const outside = await picture.evaluate((el: Element) => {
		const box = el.getBoundingClientRect();
		const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		const found: string[] = [];
		while (walk.nextNode()) {
			const words = walk.currentNode.textContent?.trim();
			if (!words) continue;
			const range = document.createRange();
			range.selectNodeContents(walk.currentNode);
			const place = range.getBoundingClientRect();
			if (place.width > 1 && (place.left < box.left - 1 || place.right > box.right + 1 || place.top < box.top - 1 || place.bottom > box.bottom + 1)) found.push(words);
		}
		return found;
	});
	expect(outside, `${name}: all words are inside the picture`).toEqual([]);
}

type Edge = { title: number; last: number; buttons: number; foot: number; opaque: number; chatInCorner: boolean; covered: string[]; top: number; height: number; faded: boolean };
/** Where the words of the large picture stand, and where it begins to fade behind the buttons. */
const edgeOf = (page: Page): Promise<Edge> =>
	page.getByTestId('tl-result-holder').evaluate((el: HTMLElement) => {
		const bottomOf = (root: Element): number => {
			const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
			let most = 0;
			while (walk.nextNode()) {
				if (!walk.currentNode.textContent?.trim()) continue;
				const range = document.createRange();
				range.selectNodeContents(walk.currentNode);
				const place = range.getBoundingClientRect();
				if (place.width > 1) most = Math.max(most, place.bottom);
			}
			return most;
		};
		const box = el.getBoundingClientRect();
		const foot = parseFloat(getComputedStyle(el).paddingBottom);
		const picture = el.querySelector('[data-testid="tl-info"]')?.getBoundingClientRect() ?? box;
		const wordsUnder = (spot: DOMRect): string[] => {
			const found: string[] = [];
			const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			while (walk.nextNode()) {
				const range = document.createRange();
				range.selectNodeContents(walk.currentNode);
				const hit = [...range.getClientRects()].some((at) => at.width > 0 && at.right > spot.left && at.left < spot.right && at.bottom > spot.top && at.top < spot.bottom);
				if (hit) found.push(walk.currentNode.textContent?.trim() ?? '');
			}
			return found.filter(Boolean);
		};
		const button = document.querySelector('[data-testid="tl-open-chat"]')?.getBoundingClientRect();
		return {
			title: bottomOf(el.querySelector('.first .ip-big') ?? el),
			last: bottomOf(el),
			buttons: document.querySelector('[data-testid="tl-mic"]')?.getBoundingClientRect().top ?? 0,
			foot: box.bottom - foot,
			opaque: box.bottom - parseFloat(getComputedStyle(el).getPropertyValue('--down-from')),
			covered: button ? wordsUnder(button) : [],
			chatInCorner: !!button && button.right <= picture.right && button.right > picture.right - 30 && button.bottom <= Math.min(picture.bottom, box.bottom - foot) + 1,
			top: parseFloat(getComputedStyle(el).getPropertyValue('--up')),
			height: innerHeight - box.bottom,
			faded: getComputedStyle(el).maskImage.includes('gradient')
		};
	});

// contract-test: tooling
test('what an answer found is its picture on the card, large and in the chat', async ({ page, browser }: { page: Page; browser: unknown }, testInfo: TestInfo) => {
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const chats: FoundChat[] = await seedFoundAnswers(page);

	const context = await createIsolatedBrowserContext(browser, freshDevice, { viewport: DEVICES[0][1], colorScheme: 'light' });
	const reader: Page = await context.newPage();
	reader.setDefaultTimeout(60_000);
	await loginToTestAccount(reader);
	for (const [device, size] of DEVICES) {
		await reader.setViewportSize(size);
		await openTimeline(reader);
		for (const { id, template } of chats) {
			const name = `${template}-${device}`;
			await test.step(name, async () => {
				const card = cardOf(reader, id);
				const small = drawnIn(card, template, '');
				await expect(small, `${name}: the card shows what was found`).toBeVisible({ timeout: 60_000 });
				// The timeline goes to its own place while it fills; only then the card is brought into view.
				await settled(reader);
				await card.scrollIntoViewIfNeeded();
				await settled(reader);
				await expect(small, `${name}: the card is on the screen`).toBeInViewport({ ratio: 0.9 });
				await expectWordsInside(small, `${name} card`);
				// The first one that the answer names, not the first one of the list.
				if (template === 'recipe') await expect(small).toContainText('Thai Chopped');
				await shoot(reader, testInfo, `${name}-1-card.png`);

				await card.click();
				const large = drawnIn(reader.getByTestId('tl-result'), template, 'large');
				const above = reader.getByTestId('tl-chat').getByTestId('tl-chat-picture');
				// A chat that ends with a question to the person opens with that question; its picture is in the chat.
				const asks = template === 'recipe';
				if (asks) {
					await reader.getByTestId('tl-open-chat').first().click();
					await drawnIn(above, template, '').last().click();
				}
				await expect(large, `${name}: a press opens the picture large`).toBeVisible({ timeout: 30_000 });
				await settled(reader);
				await expectWordsInside(large, `${name} large`);
				// playwright-determinism: allow - the pictures are made of layout classes only; the largest words have no other name
				const title = large.locator('.first .ip-big').first();
				await expect(title, `${name}: the first words of the large picture are on the screen`).toBeInViewport({ ratio: 0.9 });
				const start = await edgeOf(reader);
				expect(start.faded, `${name}: the picture fades out behind the buttons`).toBe(true);
				expect(Math.abs(start.height), `${name}: it reaches down to the edge of the window`).toBeLessThanOrEqual(1);
				expect(start.foot, `${name}: it ends above the buttons`).toBeLessThanOrEqual(start.buttons);
				expect(start.chatInCorner, `${name}: the chat button lies in the corner of the picture`).toBe(true);
				expect(start.top, `${name}: nothing fades at the top before it is scrolled`).toBe(0);
				if (device === 'laptop') expect(start.title, `${name}: the title is whole at first sight`).toBeLessThanOrEqual(start.opaque);
				await shoot(reader, testInfo, `${name}-2-large.png`);
				if (template === 'videos') {
					await large.getByTestId('tl-info-open').first().click();
					await expect(reader.getByTestId('tl-full-view'), `${name}: a press on play opens that video`).toBeVisible({ timeout: 30_000 });
					await settled(reader);
					await shoot(reader, testInfo, `${name}-2-video.png`);
					await reader.getByTestId('tl-full-back').click();
					await expect(reader.getByTestId('tl-full-view')).toBeHidden();
					await settled(reader);
				}
				const middle = await reader.getByTestId('tl-result-holder').evaluate((el: HTMLElement) => {
					const all = el.scrollHeight - el.clientHeight;
					el.scrollTop = all / 2;
					return all;
				});
				if (middle > 300) {
					await expect(reader.getByTestId('tl-result-line'), `${name}: a thin line shows the place`).toHaveCSS('opacity', '1');
					const there = await edgeOf(reader);
					expect(there.opaque, `${name}: it fades while there is more`).toBeLessThan(there.foot - 100);
					expect(there.chatInCorner, `${name}: the chat button stays while scrolling`).toBe(true);
					await expect.poll(async () => (await edgeOf(reader)).top, { message: `${name}: the upper edge fades once it is scrolled` }).toBeGreaterThan(10);
					if (template === 'recipe' && device !== 'phone') {
						await expect(title, `${name}: the name stays in view while the other half scrolls`).toBeInViewport({ ratio: 1 });
						// playwright-determinism: allow - see above
						await expect(large.locator('.first .emoji').first(), `${name}: and so does the dish`).toBeInViewport({ ratio: 1 });
					}
					await shoot(reader, testInfo, `${name}-3-large-middle.png`);
				}
				const end = await reader.getByTestId('tl-result-holder').evaluate((el: HTMLElement) => {
					el.scrollTop = el.scrollHeight;
					return { left: el.scrollHeight - el.clientHeight - el.scrollTop, moved: el.scrollTop };
				});
				expect(end.left, `${name}: the large picture scrolls to its end`).toBeLessThanOrEqual(2);
				const last = await edgeOf(reader);
				await expect.poll(async () => { const at = await edgeOf(reader); return at.opaque - at.foot; }, { message: `${name}: nothing is faded at the end` }).toBeGreaterThanOrEqual(0);
				expect((await edgeOf(reader)).covered, `${name}: no words lie under the chat button at the end`).toEqual([]);
				expect(last.last, `${name}: at the end the last line stands clear above the buttons`).toBeLessThanOrEqual(last.foot);
				if (end.moved > 40) await shoot(reader, testInfo, `${name}-3-large-z-end.png`);
				await expect(reader.getByTestId('tl-result-line'), `${name}: the line goes away`).toHaveCSS('opacity', '0');

				await reader.getByTestId('tl-open-chat').first().click();
				// The picture of the card lies below the answer's own one: the upper one is what is seen.
				await expect(drawnIn(above, template, '').last(), `${name}: the picture stands above the answer`).toBeVisible({ timeout: 60_000 });
				await settled(reader);
				await expectWordsInside(drawnIn(above, template, '').last(), `${name} chat`);
				await shoot(reader, testInfo, `${name}-4-chat.png`);
			});
			await openTimeline(reader);
		}
	}
	await context.close();
});
