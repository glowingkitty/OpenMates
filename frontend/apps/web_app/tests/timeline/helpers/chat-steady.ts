/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * What is seen in the moments after a tap on a card, in Safari's engine on one device: the
 * question, its picture if it has one, and the answer appear together in their final places, no message moves
 * by more than a pixel afterwards, no further message appears in view, and the buttons below keep their size. Every drawn frame is
 * looked at, and how long only the picture is seen after the glide is written down (not judged:
 * a test machine is slower than a real device). The chats are stored encrypted beforehand; no inference runs.
 * Every chat gets a browser of its own, so that a long run does not fill the test machine, and
 * every opening is written down at once.
 */
import type { Browser, Page, TestInfo } from '@playwright/test';
import type { Device } from './webkit-devices';

const { test, expect } = require('../../helpers/cookie-audit');
const { getTestAccount } = require('../../signup-flow-helpers');
const { skipWithoutCredentials } = require('../../helpers/env-guard');
const { loginToTestAccount } = require('../../helpers/chat-test-helpers');
const { seedLongChat, seedPictureChats } = require('./seed-picture-chats');
const { seedShortTalk } = require('./seed-short-talk');
const { settled } = require('./settled');
const { launchWebkit, signedInDevice } = require('./webkit-devices');

const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const { email, password, otpKey } = getTestAccount();
const PARTS = { question: 'tl-msg-user', picture: 'tl-chat-picture', answer: 'tl-msg-assistant' };
const WATCH_MS = 4_000;

interface Frame {
	at: number;
	/** Upper edge of every part that is seen, in pixels from the top of the window. */
	tops: Record<string, number>;
	/** The messages in view, by their first words. */
	inView: string[];
	/** Height of the big button. */
	button: number | null;
}
type Watching = Window & { __frames?: Frame[]; __glideEnd?: number | null; __watched?: { frames: number; clock: number } | null; __stages?: Record<string, number>; __late?: number[] };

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
				// When the parts of the opened chat come into the page, also while no frame is drawn.
				const stages: Record<string, number> = {};
				own.__stages = stages;
				// The browser says so when a size changed too late in a frame to be answered in it.
				const late: number[] = [];
				own.__late = late;
				window.addEventListener('error', (e) => {
					if (e.message.includes('ResizeObserver loop')) late.push(Math.round(performance.now() - tap));
				});
				const note = (name: string): void => void (stages[name] ??= Math.round(performance.now() - tap));
				const built = new MutationObserver(() => {
					const thread = document.querySelector('[data-testid="tl-chat-thread"]');
					if (!thread) return;
					note('chat');
					if (thread.querySelector('[data-testid^="tl-msg-"]')) note('firstMessage');
					if (thread.querySelector('[data-testid="tl-msg-assistant"]')?.textContent?.trim()) note('firstWords');
					if (!thread.classList.contains('waits')) note('shown');
					stages.lastMessage = thread.querySelectorAll('[data-testid^="tl-msg-"]').length === count ? stages.lastMessage : Math.round(performance.now() - tap);
					count = thread.querySelectorAll('[data-testid^="tl-msg-"]').length;
				});
				let count = 0;
				built.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
				const run = document.startViewTransition;
				if (run)
					document.startViewTransition = function (...args: Parameters<typeof run>) {
						const transition = run.apply(document, args);
						document.startViewTransition = run;
						// A glide that fails is reported by the page itself; then there is no end to note.
						transition.finished.then(() => (own.__glideEnd = Math.round(performance.now() - tap)), () => undefined);
						return transition;
					} as typeof run;
				// The page corrects its places after the frame's callbacks and before it is drawn. An
				// observer's first report is taken in between those two, so it tells what was drawn.
				const look = (): void => {
					const at = Math.round(performance.now() - tap);
					// Both clocks have to agree that the time is over: a stalled machine can make one of them jump.
					const over = at >= length && Date.now() - tapClock >= length;
					const watched = (): void => void (own.__watched = { frames: at, clock: Date.now() - tapClock });
					const room = document.querySelector('[data-testid="tl-chat-thread"]');
					if (document.querySelector('[data-testid="tl-card-screen"]')) {
						const seen = (el: Element): boolean => getComputedStyle(el).visibility === 'visible' && !document.querySelector('.tl-root.ahead');
						const picture = document.querySelector(`[data-testid="${parts.picture}"]`);
						const side = (el: Element): number => (picture ? picture.compareDocumentPosition(el) : 0);
						const wanted = new Map<Element, string>();
						for (const [name, id] of Object.entries(parts)) {
							// The question right above the picture and the answer right below it: earlier messages are added above them later.
							const all = [...document.querySelectorAll(`[data-testid="${id}"]`)];
							// Without a picture they are the last ones, which the chat opens at.
							const el =
								name === 'question' && picture ? all.findLast((e) => side(e) & Node.DOCUMENT_POSITION_PRECEDING)
								: name === 'answer' && picture ? all.find((e) => side(e) & Node.DOCUMENT_POSITION_FOLLOWING)
								: all.at(-1);
							if (el && seen(el)) wanted.set(el, name);
						}
						const messages = [...document.querySelectorAll('[data-testid="tl-msg-user"], [data-testid="tl-msg-assistant"]')].filter(seen);
						const mic = document.querySelector('[data-testid="tl-mic"]');
						const drawn = new IntersectionObserver((entries) => {
							drawn.disconnect();
							const places = new Map(entries.map((e) => [e.target, e.boundingClientRect]));
							const edge = room && places.get(room);
							const tops: Record<string, number> = {};
							for (const [el, name] of wanted) {
								const place = places.get(el);
								if (place) tops[name] = place.top;
							}
							const inView = messages
								.filter((el) => {
									const place = places.get(el);
									return !!edge && !!place && place.bottom > edge.top + 1 && place.top < edge.bottom - 1;
								})
								.map((el) => (el.textContent ?? '').trim().slice(0, 24));
							frames.push({ at, tops, inView, button: (mic && places.get(mic)?.height) ?? null });
							if (over) watched();
						});
						for (const el of new Set([room, mic, ...wanted.keys(), ...messages])) if (el) drawn.observe(el);
					} else if (over) watched();
					if (!over) requestAnimationFrame(look);
				};
				requestAnimationFrame(look);
			};
			document.addEventListener('pointerdown', begin, { capture: true, once: true });
		},
		{ parts: PARTS, length: WATCH_MS }
	);
}

const spread = (values: number[]): number => Math.max(...values) - Math.min(...values);

/** Opens four kinds of chats three times each on `device` and looks at every drawn frame. */
export async function standsStill(page: Page, testInfo: TestInfo, device: Device): Promise<void> {
	test.setTimeout(16 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const [bridge, thanks] = await seedPictureChats(page, { kinds: ['image', 'none'] });
	const talk = await seedShortTalk(page);
	const long = await seedLongChat(page);
	const notes: Record<string, unknown>[] = [];
	try {
		for (const chat of [bridge, thanks, talk, long]) {
			const browser: Browser = await launchWebkit();
			try {
				const { context, page: own } = await signedInDevice(browser, device);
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
						// A chat of words only shows the first message on its card; in the chat such answers have no picture.
						// Right after signing in the picture comes later than the card. How late is noted, not judged here.
						const asked = Date.now();
						const pic = card.getByTestId('tl-card-pic');
						await expect(pic, `${where}: its card is filled`).toHaveAttribute('data-picture', chat === bridge || chat === long ? 'image' : /./, { timeout: 60_000 });
						const pictureWaitMs = Date.now() - asked;
						await settled(own, 500, 10_000);
						const onCard = await pic.getAttribute('data-picture');
						const parts = chat === bridge || chat === long ? ['question', 'picture', 'answer'] : ['question', 'answer'];
						await watch(own);
						await card.tap();
						await expect(own.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chat.chatId);
						await expect(own.getByTestId('tl-msg-assistant').first()).toBeVisible({ timeout: 60_000 });
						await expect.poll(() => own.evaluate(() => (window as Watching).__watched ?? null), { timeout: 60_000, message: 'the whole time was watched' }).not.toBeNull();
						const watched = await own.evaluate(() => (window as Watching).__watched);
						const frames: Frame[] = await own.evaluate(() => (window as Watching).__frames ?? []);
						await testInfo.attach(`${device.name}-${chat.title.replaceAll(' ', '-')}-${visit.replaceAll(' ', '-')}.png`, { body: await own.screenshot(), contentType: 'image/png' });

						const withWords = frames.filter((f) => f.inView.length > 0);
						const seen = (part: string): Frame[] => frames.filter((f) => part in f.tops);
						const first = Object.fromEntries(parts.map((part) => [part, seen(part)[0]?.at ?? null]));
						const moved = Object.fromEntries(parts.map((part) => [part, spread(seen(part).map((f) => f.tops[part]))]));
						const buttons = frames.flatMap((f) => (f.button === null ? [] : [f.button]));
						const glideEnd = await own.evaluate(() => (window as Watching).__glideEnd ?? null);
						const words = first.question ?? null;
						/** When something seen changed its place, and where to. */
						const jumps = frames.flatMap((f, i) => {
							const before = frames[i - 1]?.tops ?? {};
							const from = parts.filter((part) => part in f.tops && part in before && Math.abs(f.tops[part] - before[part]) > 1);
							return from.length > 0 ? [{ at: f.at, ...Object.fromEntries(from.map((part) => [part, [Math.round(before[part]), Math.round(f.tops[part])]])) }] : [];
						});
						const note = {
							where, onCard, pictureWaitMs, stages: await own.evaluate(() => (window as Watching).__stages ?? {}), jumps, sizesTooLate: await own.evaluate(() => (window as Watching).__late ?? []), frames: frames.length, watched, screenAt: frames[0]?.at ?? null, glideEnd, first,
							// Negative: the words were there before the glide had ended.
							onlyPictureAfterGlideMs: glideEnd === null || words === null ? null : words - glideEnd,
							waitedMs: words === null || !frames[0] ? null : words - frames[0].at,
							moved, button: spread(buttons),
							inViewFirst: withWords[0]?.inView ?? [], inViewLast: withWords.at(-1)?.inView ?? []
						};
						console.log(`[chat-steady] ${JSON.stringify(note)}`);
						notes.push(note);
						await testInfo.attach(`moment-${notes.length}`, { body: JSON.stringify(note), contentType: 'application/json' });
						const said = JSON.stringify(note);
						const last = frames.at(-1)?.tops ?? {};
						expect(Object.keys(last).sort(), `everything is there: ${said}`).toEqual([...parts].sort());
						expect(first.question, `question and answer appear together: ${said}`).toBe(first.answer);
						for (const part of parts) expect.soft(moved[part], `${part} does not move: ${said}`).toBeLessThanOrEqual(1);
						expect.soft(note.inViewFirst, `no message appears in view later: ${said}`).toEqual(note.inViewLast);
						expect.soft(spread(buttons), `the big button keeps its size: ${said}`).toBeLessThanOrEqual(1);
						const order = [...parts].sort((a, b) => last[a] - last[b]);
						expect(order, `their order: ${said}`).toEqual([...parts]);
						await own.getByTestId('tl-back').tap();
						await expect(own.getByTestId('tl-card-screen')).toHaveCount(0);
					});
				}
				await context.close();
			} finally {
				await browser.close();
			}
		}
	} finally {
		await testInfo.attach('moments', { body: JSON.stringify(notes, null, 1), contentType: 'application/json' });
	}
}
