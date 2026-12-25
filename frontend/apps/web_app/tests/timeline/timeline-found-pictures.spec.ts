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
	['laptop', { width: 1280, height: 800 }]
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
				await shoot(reader, testInfo, `${name}-2-large.png`);
				const end = await reader.getByTestId('tl-result-holder').evaluate((el: HTMLElement) => {
					el.scrollTop = el.scrollHeight;
					return { left: el.scrollHeight - el.clientHeight - el.scrollTop, moved: el.scrollTop };
				});
				expect(end.left, `${name}: the large picture scrolls to its end`).toBeLessThanOrEqual(2);
				if (end.moved > 40) await shoot(reader, testInfo, `${name}-3-large-end.png`);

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
