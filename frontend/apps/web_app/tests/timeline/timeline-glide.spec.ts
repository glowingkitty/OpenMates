/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=taps on cards only, no sound is played or recorded
/**
 * Changes of view that come faster than their animation, in Safari's engine at iPhone and iPad
 * size: whatever is tapped, the right screen shows at the end, no card keeps a transition name,
 * and a normal open and close is never skipped by the browser.
 */
export {};
import type { Browser, Page } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { seedPictureChats } = require('./helpers/seed-picture-chats');
const { settled } = require('./helpers/settled');
const { IPHONE, IPAD, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');

const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const { email, password, otpKey } = getTestAccount();

type Counted = Window & { __glides?: number; __fade?: string[] };

/** Names of cards that are set right now; at rest there must be none. */
const cardNames = (page: Page): Promise<string[]> =>
	page.evaluate(() =>
		[...document.querySelectorAll('*')].map((el) => getComputedStyle(el).viewTransitionName).filter((name) => name?.startsWith('c-'))
	);
const glides = (page: Page): Promise<number> => page.evaluate(() => (window as Counted).__glides ?? 0);

async function openTimeline(page: Page): Promise<void> {
	await page.goto(`${BASE}/dev/timeline?day=day&theme=light`);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('tl-card').first()).toBeVisible({ timeout: 30_000 });
	await settled(page, 1_000, 10_000);
}

async function atRest(page: Page, screen: 'timeline' | 'card'): Promise<void> {
	await settled(page, 400, 8_000);
	await expect(page.getByTestId('tl-card-screen')).toHaveCount(screen === 'card' ? 1 : 0);
	expect(await cardNames(page), 'transition names left on cards').toEqual([]);
}

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('quick taps and reduced motion end on the right screen', async ({ page }: { page: Page }) => {
	test.setTimeout(15 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	await seedPictureChats(page, { kinds: ['image', 'web', 'none'] });
	const browser: Browser = await launchWebkit();
	try {
		for (const device of [IPHONE, IPAD]) {
			await test.step(device.name, async () => {
				const { context, page: own } = await signedInDevice(browser, device);
				const skipped: string[] = [];
				// Every warning and error counts. Notes for developers (debug) are about other things, like a switch that is off.
				own.on('console', (m: { text(): string; type(): string }) => {
					if (m.type() !== 'debug' && m.text().includes('[timeline]')) skipped.push(m.text());
				});
				await own.addInitScript(() => {
					const run = document.startViewTransition;
					if (!run) return;
					document.startViewTransition = function (...args: Parameters<typeof run>) {
						(window as Counted).__glides = ((window as Counted).__glides ?? 0) + 1;
						const transition = run.apply(document, args);
						void transition.ready.then(
							() => ((window as Counted).__fade = document.getAnimations().map((a) => (a as CSSAnimation).animationName ?? '')),
							() => undefined
						);
						return transition;
					} as typeof run;
				});
				await openTimeline(own);
				const card = own.getByTestId('tl-card').last();
				const back = own.getByTestId('tl-back');

				await card.scrollIntoViewIfNeeded();
				await settled(own, 400, 8_000);
				const placeBefore = (await card.boundingBox()).y;
				await card.tap();
				await atRest(own, 'card');
				await back.tap();
				await atRest(own, 'timeline');
				expect(await glides(own), 'open and close both glide').toBe(2);
				expect(await own.evaluate(() => (window as Counted).__fade), 'the page behind the card fades').toContain('tl-page-out');
				expect(Math.abs((await card.boundingBox()).y - placeBefore), 'the list stands where it was').toBeLessThan(2);
				expect(skipped, 'a normal open and close is not skipped').toEqual([]);

				// Back while the card is still opening, then open again while it is still closing.
				await card.tap();
				await back.tap();
				await atRest(own, 'timeline');
				await card.tap();
				await back.tap();
				await card.tap();
				await atRest(own, 'card');

				await back.tap();
				await atRest(own, 'timeline');
				await own.emulateMedia({ reducedMotion: 'reduce' });
				const before = await glides(own);
				await card.tap();
				await atRest(own, 'card');
				await back.tap();
				await atRest(own, 'timeline');
				expect(await glides(own), 'no animation with reduced motion').toBe(before);
				await context.close();
			});
		}
	} finally {
		await browser.close();
	}
});
