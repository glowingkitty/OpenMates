/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening stored chats, no sound is played or recorded
/**
 * What is seen in the moments after a tap on a card, in Safari's engine on iPhone and iPad: the
 * question, the picture and the answer appear together in their final places, no message moves
 * by more than a pixel afterwards, and the buttons below keep their size. Every drawn frame is
 * looked at, and how long only the picture is seen after the glide is written down (not judged:
 * a test machine is slower than a real device). The chats are stored encrypted beforehand; no inference runs.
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
const PARTS = { question: 'tl-msg-user', picture: 'tl-chat-picture', answer: 'tl-msg-assistant' };
const WATCH_MS = 4_000;

interface Frame {
	at: number;
	/** Upper edge of every part that is seen, in pixels from the top of the window. */
	tops: Record<string, number>;
	/** Height of the big button. */
	button: number | null;
}
type Watching = Window & { __frames?: Frame[]; __glideEnd?: number | null; __watched?: { frames: number; clock: number } | null };

/** Writes down every frame from the next touch on. */
async function watch(page: Page): Promise<void> {
	await page.evaluate(
		({ parts, length }) => {
			const frames: Frame[] = [];
			const own = window as Watching;
			own.__frames = frames;
			own.__glideEnd = null;
			own.__watched = null;
			const begin = (): void => {
				const tap = performance.now();
				const tapClock = Date.now();
				const run = document.startViewTransition;
				if (run)
					document.startViewTransition = function (...args: Parameters<typeof run>) {
						const transition = run.apply(document, args);
						document.startViewTransition = run;
						// A glide that fails is reported by the page itself; then there is no end to note.
						transition.finished.then(() => (own.__glideEnd = Math.round(performance.now() - tap)), () => undefined);
						return transition;
					} as typeof run;
				const look = (): void => {
					const at = Math.round(performance.now() - tap);
					if (document.querySelector('[data-testid="tl-card-screen"]')) {
						const tops: Record<string, number> = {};
						for (const [name, id] of Object.entries(parts)) {
							const el = document.querySelector(`[data-testid="${id}"]`);
							if (el && getComputedStyle(el).visibility === 'visible') tops[name] = el.getBoundingClientRect().top;
						}
						frames.push({ at, tops, button: document.querySelector('[data-testid="tl-mic"]')?.getBoundingClientRect().height ?? null });
					}
					// Both clocks have to agree that the time is over: a stalled machine can make one of them jump.
					if (at < length || Date.now() - tapClock < length) requestAnimationFrame(look);
					else own.__watched = { frames: at, clock: Date.now() - tapClock };
				};
				requestAnimationFrame(look);
			};
			document.addEventListener('pointerdown', begin, { capture: true, once: true });
		},
		{ parts: PARTS, length: WATCH_MS }
	);
}

const spread = (values: number[]): number => Math.max(...values) - Math.min(...values);

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('an opened chat stands still from the moment it is seen', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const [bridge, thanks] = await seedPictureChats(page, { kinds: ['image', 'none'] });
	const browser: Browser = await launchWebkit();
	const notes: Record<string, unknown>[] = [];
	try {
		for (const device of [IPHONE, IPAD]) {
			const { context, page: own } = await signedInDevice(browser, device);
			// An answer in words has a picture too: the one drawn from its words.
			for (const chat of [bridge, thanks]) {
				const parts = ['question', 'picture', 'answer'];
				for (const visit of ['first', 'again', 'after a reload']) {
					const where = `${device.name}, ${chat.title}, ${visit}`;
					await test.step(where, async () => {
						if (visit !== 'again') {
							await own.goto(`${BASE}/dev/timeline?day=day&theme=light`);
							await expect(own.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
						}
						const card = own.locator(`[data-testid="tl-card"][data-card-id="${chat.chatId}"]`).first();
						await expect(card).toBeVisible({ timeout: 60_000 });
						await card.scrollIntoViewIfNeeded();
						await settled(own, 500, 10_000);
						await watch(own);
						await card.tap();
						await expect(own.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chat.chatId);
						await expect(own.getByTestId('tl-msg-assistant')).toBeVisible({ timeout: 60_000 });
						await expect.poll(() => own.evaluate(() => (window as Watching).__watched ?? null), { timeout: 60_000, message: 'the whole time was watched' }).not.toBeNull();
						const watched = await own.evaluate(() => (window as Watching).__watched);
						const frames: Frame[] = await own.evaluate(() => (window as Watching).__frames ?? []);
						await testInfo.attach(`${device.name}-${chat.kind}-${visit.replaceAll(' ', '-')}.png`, { body: await own.screenshot(), contentType: 'image/png' });

						const seen = (part: string): Frame[] => frames.filter((f) => part in f.tops);
						const first = Object.fromEntries(parts.map((part) => [part, seen(part)[0]?.at ?? null]));
						const moved = Object.fromEntries(parts.map((part) => [part, spread(seen(part).map((f) => f.tops[part]))]));
						const buttons = frames.flatMap((f) => (f.button === null ? [] : [f.button]));
						const glideEnd = await own.evaluate(() => (window as Watching).__glideEnd ?? null);
						const words = first.question ?? null;
						const note = {
							where, frames: frames.length, watched, screenAt: frames[0]?.at ?? null, glideEnd, first,
							// Negative: the words were there before the glide had ended.
							onlyPictureAfterGlideMs: glideEnd === null || words === null ? null : words - glideEnd,
							waitedMs: words === null || !frames[0] ? null : words - frames[0].at,
							moved, button: spread(buttons)
						};
						console.log(`[chat-steady] ${JSON.stringify(note)}`);
						notes.push(note);
						const said = JSON.stringify(note);
						const last = frames.at(-1)?.tops ?? {};
						expect(Object.keys(last).sort(), `everything is there: ${said}`).toEqual([...parts].sort());
						expect(first.question, `question and answer appear together: ${said}`).toBe(first.answer);
						for (const part of parts) expect.soft(moved[part], `${part} does not move: ${said}`).toBeLessThanOrEqual(1);
						expect.soft(spread(buttons), `the big button keeps its size: ${said}`).toBeLessThanOrEqual(1);
						const order = [...parts].sort((a, b) => last[a] - last[b]);
						expect(order, `their order: ${said}`).toEqual([...parts]);
						await own.getByTestId('tl-back').tap();
						await expect(own.getByTestId('tl-card-screen')).toHaveCount(0);
					});
				}
			}
			await context.close();
		}
	} finally {
		await testInfo.attach('moments', { body: JSON.stringify(notes, null, 1), contentType: 'application/json' });
		await browser.close();
	}
});
