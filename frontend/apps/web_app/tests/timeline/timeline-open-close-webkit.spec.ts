/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=taps on cards only, no sound is played or recorded
/**
 * Opening and closing a card in Safari's engine at iPhone and iPad size: the tapped card's screen
 * shows, back returns to the timeline, also with taps faster than the animation. Says nothing about
 * how the change looks; what the browser reports about skipped animations is attached, not judged.
 */
export {};
import type { Browser, Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { seedPictureChats } = require('./helpers/seed-picture-chats');
const { settled } = require('./helpers/settled');
const { IPHONE, IPAD, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');

const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const { email, password, otpKey } = getTestAccount();

async function atRest(page: Page, screen: 'timeline' | 'card'): Promise<void> {
	await settled(page, 400, 8_000);
	await expect(page.getByTestId('tl-card-screen')).toHaveCount(screen === 'card' ? 1 : 0);
	if (screen === 'timeline') await expect(page.getByTestId('tl-card').last()).toBeVisible();
}

/** The list behind an opened card. It must not change while covered: that work would stop the glide. */
const listOf = (page: Page): Promise<{ height: number; scrolled: number; lineRows: number }> =>
	page.evaluate(() => ({
		height: document.querySelector('[data-testid="tl-timeline"]')?.clientHeight ?? -1,
		scrolled: Math.round(document.querySelector('[data-testid="tl-scroll"]')?.scrollTop ?? -1),
		lineRows: document.querySelectorAll('[data-testid="tl-rail-item"]').length
	}));

test.describe.configure({ retries: 0 });

const LEAVING = 'loading the timeline';

// contract-test: tooling
test('a card opens and closes in WebKit at iPhone and iPad size', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	await seedPictureChats(page, { kinds: ['image', 'web', 'none'] });
	const browser: Browser = await launchWebkit();
	try {
		for (const device of [IPHONE, IPAD]) {
			await test.step(device.name, async () => {
				const { context, page: own } = await signedInDevice(browser, device);
				const reported: string[] = [];
				const errors: string[] = [];
				const movedPx: number[] = [];
				own.on('console', (m: { text(): string }) => {
					if (m.text().includes('[timeline]')) reported.push(m.text());
				});
				let step = 'start page after signing in';
				/** Requests of the start page that the test itself cut off by leaving it; listed, not judged. */
				const cutOff: string[] = [];
				own.on('pageerror', (error: Error) => {
					const path = own.url().replace(BASE, '');
					// "Context is stopped" is what WebKit says when the left page's own script is ended.
					const cut = / due to access control checks\.?$|^Context is stopped$/;
					const leaving = step === LEAVING && path === '/' && cut.test(error.message.trim());
					if (leaving) console.log(`[open-close] cut off by leaving: ${error.message}`);
					(leaving ? cutOff : errors).push(`${step}, ${path}: ${error.message} ${(error.stack ?? '').split('\n').slice(0, 3).join(' | ')}`);
				});
				const shoot = async (name: string): Promise<void> =>
					testInfo.attach(`${device.name}-${name}`, { body: await own.screenshot(), contentType: 'image/png' });

				// Signing in ends on the start page. Left while it still loads, WebKit reports its cut-off requests as errors:
				// they are listed. What counts is the timeline and its first card.
				step = LEAVING;
				await own.goto(`${BASE}/dev/timeline?day=day&theme=light`);
				await expect(own.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
				const cards = own.getByTestId('tl-card');
				await expect(cards.first()).toBeVisible({ timeout: 30_000 });
				await settled(own, 1_000, 10_000);
				const back = own.getByTestId('tl-back');
				step = 'after the page was ready';

				const count = await cards.count();
				for (let i = 0; i < count; i += 1) {
					const card = cards.nth(i);
					const id = await card.getAttribute('data-card-id');
					expect(id).toBeTruthy();
					await card.scrollIntoViewIfNeeded();
					await settled(own, 400, 8_000);
					if (i === 0) await shoot('1-timeline');
					step = `card ${i + 1} opening`;
					const before = (await card.boundingBox())?.y ?? NaN;
					const list = await listOf(own);
					await card.tap();
					await atRest(own, 'card');
					expect.soft(await listOf(own), `the list rests behind card ${i + 1}`).toEqual(list);
					await expect(own.getByTestId('tl-card-screen'), 'the tapped card is the opened one').toHaveAttribute('data-card-id', id);
					await shoot(`2-card-${i + 1}-open`);
					if (i === 0) {
						// A turned device or a changed window: the covered list follows, it is not frozen.
						await own.setViewportSize({ width: device.width, height: device.height - 100 });
						await settled(own, 400, 8_000);
						expect.soft((await listOf(own)).height, 'the covered list follows the window').toBe(list.height - 100);
						await own.setViewportSize({ width: device.width, height: device.height });
						await settled(own, 400, 8_000);
						expect.soft(await listOf(own), 'and returns with it').toEqual(list);
					}
					step = `card ${i + 1} closing`;
					await back.tap();
					await atRest(own, 'timeline');
					step = `card ${i + 1} closed`;
					await settled(own, 400, 8_000);
					const moved = Math.round(((await card.boundingBox())?.y ?? NaN) - before);
					movedPx.push(moved);
					expect.soft(Math.abs(moved), `card ${i + 1} stands where it was after closing`).toBeLessThanOrEqual(2);
					if (i === 0) await shoot('3-closed');
				}

				// The large card under Now has its own button.
				const hero = own.getByTestId('tl-hero-open');
				if (await hero.count()) {
					await hero.first().tap();
					await atRest(own, 'card');
					await back.tap();
					await atRest(own, 'timeline');
				}

				// Back while the card is still opening, then open again while it is still closing.
				step = 'quick taps';
				const last = cards.last();
				await last.tap();
				await back.tap();
				await atRest(own, 'timeline');
				await last.tap();
				await back.tap();
				await last.tap();
				await atRest(own, 'card');

				// Opened by its address: closing shows the list at Now, already in the picture the card glides to.
				step = 'opened by address';
				await own.reload();
				await expect(own.locator('[data-testid="tl-timeline"][data-ready="true"]')).toBeAttached({ timeout: 90_000 });
				await atRest(own, 'card');
				await own.evaluate(() => {
					const kept = window as unknown as { scrolledInPicture?: number };
					const run = document.startViewTransition.bind(document) as (change: () => Promise<void>) => ViewTransition;
					document.startViewTransition = ((change: () => Promise<void>) =>
						run(async () => {
							await change();
							kept.scrolledInPicture = document.querySelector('[data-testid="tl-scroll"]')?.scrollTop ?? -1;
						})) as typeof document.startViewTransition;
				});
				await back.tap();
				await atRest(own, 'timeline');
				const placed = {
					inPicture: await own.evaluate(() => Math.round((window as unknown as { scrolledInPicture?: number }).scrolledInPicture ?? -1)),
					atRest: (await listOf(own)).scrolled
				};
				expect.soft(placed.inPicture, 'the list does not jump after the glide').toBe(placed.atRest);
				await shoot('4-closed-after-address');

				await testInfo.attach(`${device.name}-browser-reports`, { body: JSON.stringify({ cards: count, movedPx, placed, reported, errors, cutOff }, null, 2), contentType: 'application/json' });
				expect.soft(errors, 'no errors on the page').toEqual([]);
				expect.soft(reported.filter((text) => text.includes('failed')), 'no change of view failed').toEqual([]);
				await context.close();
			});
		}
	} finally {
		await browser.close();
	}
});
