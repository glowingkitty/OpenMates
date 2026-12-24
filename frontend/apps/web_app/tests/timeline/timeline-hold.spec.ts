/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=only positions are judged, no sound
/**
 * An arriving chat does not move what a person looks at. Two screens above Now, a new chat arrives
 * and the first visible chat gets a new message, both sent from another device of the account: the
 * cards on the screen stay within 2 px, also under a resting finger and while the list glides.
 * Someone at Now stays at Now. The chat under the resting finger gets a name of one line instead of two:
 * its row keeps its height, so the cards below it stay too.
 *
 * A gliding list is judged by LOST ROWS, not by frame timing: a step from one painted frame to the
 * next that is as long as a row or longer fails. Shorter steps are not judged, because a busy machine
 * paints a glide in uneven steps; they are written to positions.json.
 *
 * Chromium scrolls with real touches. In WebKit the list is moved by script: Playwright has neither
 * a finger nor a wheel for its phone, so SAFARI'S OWN FINGER GLIDE IS NOT COVERED HERE; it is checked in the iOS simulator.
 * The times of the seeded chats are set in the disposable test database.
 */
export {};
import type { Browser, CDPSession, Page, TestInfo } from '@playwright/test';
import type { PictureChat } from './helpers/seed-picture-chats';
import type { FinishedChat, StoredEmbed } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount, sendMessage, startNewChat, waitForAssistantMessage } = require('../helpers/chat-test-helpers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { seedPictureChats } = require('./helpers/seed-picture-chats');
const { setChatTimes } = require('./helpers/isolated-chat-dates');
const { settled } = require('./helpers/settled');
const { IPHONE, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');

const { email, password, otpKey } = getTestAccount();
const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const LIMIT_PX = 2;
/**
 * How exactly Chromium itself follows a scripted finger. Measured on a bare page with one long
 * list and none of our code: the same drag of 60 px, 40 times, moved the list by 57 to 60 px.
 * Only for the check that the list still hangs on the finger, never for cards standing still.
 */
const FINGER_PX = 3;
/** Where the Now heading stands on a phone, in px below the top edge of the list. */
const NOW_TOP = 158;
const HOUR = 3600;
const PHOTOS = 8;
/** Finger speed of a fling in px per ms. */
const FLING = 1.6;

const TOPICS: ReadonlyArray<readonly [string, string, string]> = [
	['Bread without kneading', 'cooking_food', 'wheat'],
	['Night train to Vienna', 'maps_places', 'train-front'],
	['Watering tomatoes on a sunny balcony in the middle of summer', 'home_garden', 'sprout'],
	['Tyres for the winter', 'mobility', 'car'],
	['Present for a teacher', 'shopping', 'gift'],
	['Learning Spanish verbs', 'language_learning', 'languages']
];

interface Frame {
	at: number;
	/** Distance of every card on the screen to the top edge of the list, in px. */
	tops: Record<string, number>;
	/** Distance of the Now heading to the top edge of the list, and of the list to its lower end. */
	now: number;
	end: number;
	/** The title on the large card and the height of that card. */
	large: string;
	/** Height of the whole list and of its first row ("Show older chats"). */
	height: number;
	older: number;
}
interface Watch {
	frames: Frame[];
	states: Record<string, string[]>;
	stop: boolean;
}
type Watching = Window & { __watch?: Watch };

/** Writes down every painted frame until `stopWatch`. */
const startWatch = (page: Page) =>
	page.evaluate(() => {
		const watch: Watch = { frames: [], states: {}, stop: false };
		(window as Watching).__watch = watch;
		const look = (at: number): void => {
			const sc = document.querySelector('[data-testid="tl-scroll"]');
			if (!sc || watch.stop) return;
			const box = sc.getBoundingClientRect();
			const tops: Record<string, number> = {};
			for (const el of sc.querySelectorAll<HTMLElement>('[data-testid="tl-card"][data-card-id]')) {
				const b = el.getBoundingClientRect();
				if (b.bottom <= box.top || b.top >= box.bottom) continue;
				const id = el.dataset.cardId ?? '';
				tops[id] = b.top - box.top;
				const state = el.dataset.state ?? '';
				const seen = (watch.states[id] ??= []);
				if (seen[seen.length - 1] !== state) seen.push(state);
			}
			const heading = sc.querySelector('h2.nowh');
			const hero = sc.querySelector<HTMLElement>('.hero');
			watch.frames.push({
				at,
				tops,
				now: heading ? heading.getBoundingClientRect().top - box.top : NaN,
				end: sc.scrollHeight - sc.clientHeight - sc.scrollTop,
				height: sc.scrollHeight,
				older: sc.querySelector<HTMLElement>('[data-testid="tl-older"]')?.offsetHeight ?? 0,
				large: `${hero?.querySelector('h3')?.textContent?.trim() ?? ''} (${hero?.offsetHeight ?? 0} px)`
			});
			requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	});

const stopWatch = (page: Page): Promise<Watch> =>
	page.evaluate(() => {
		const watch = (window as Watching).__watch;
		if (!watch) throw new Error('nothing was watched');
		watch.stop = true;
		return watch;
	});

/** The largest way any card on the first frame went from its place. */
function drift({ frames }: Watch): number {
	const first = frames[0].tops;
	return Math.max(0, ...frames.flatMap((f) => Object.keys(first).map((id) => (id in f.tops ? Math.abs(f.tops[id] - first[id]) : Infinity))));
}

/** The shortest row of the list: the smallest distance between two cards that follow each other. */
function shortestRow({ frames }: Watch): number {
	const rows = frames.flatMap(({ tops }) => {
		const sorted = Object.values(tops).sort((one, two) => one - two);
		return sorted.slice(1).map((top, i) => top - sorted[i]);
	});
	return Math.min(...rows.filter((px) => px > 0));
}

/** While the list moves: how far cards moved against each other, and steps as long as a row. */
function gliding(watch: Watch): { apart: number; lost: number[]; row: number; way: number } {
	const { frames } = watch;
	const row = shortestRow(watch);
	let apart = 0;
	let way = 0;
	const lost: number[] = [];
	for (let i = 1; i < frames.length; i += 1) {
		const [was, is] = [frames[i - 1], frames[i]];
		const steps = Object.keys(is.tops).filter((id) => id in was.tops).map((id) => is.tops[id] - was.tops[id]);
		// No card in common: the whole screen was exchanged between two frames.
		if (!steps.length) {
			lost.push(Infinity);
			continue;
		}
		apart = Math.max(apart, Math.max(...steps) - Math.min(...steps));
		way += Math.abs(steps[0]);
		if (Math.abs(steps[0]) >= row - LIMIT_PX) lost.push(Math.round(steps[0]));
	}
	return { apart, lost, row, way };
}

/** What a reader needs to find the cause: every moment at which cards stood elsewhere than before. */
function moments({ frames }: Watch): string[] {
	const lines: string[] = [];
	for (let i = 1; i < frames.length; i += 1) {
		const [was, is] = [frames[i - 1], frames[i]];
		const steps = Object.keys(is.tops).filter((id) => id in was.tops).map((id) => Math.round(is.tops[id] - was.tops[id]));
		if (!steps.some((step) => step !== 0)) continue;
		lines.push(`${Math.round(is.at - frames[0].at)} ms (+${Math.round(is.at - was.at)}): ${[...new Set(steps)].join('/')} on ${steps.length} cards, now ${Math.round(is.now)}, end ${Math.round(is.end)}`);
	}
	return lines;
}

/** One way to move the list, with a finger or by script. */
interface Mover {
	/** Moves the list by `px` towards older chats (negative: towards Now) and lets it come to rest. */
	pull(px: number): Promise<void>;
	/** One quick push; returns while the list may still glide. */
	push(up: boolean): Promise<void>;
}

/** The middle of the free list: a drag of 400 px starts below a notice and ends above the bar. */
const MIDDLE = { x: IPHONE.width / 2, y: 450 };

class Finger implements Mover {
	constructor(private readonly page: Page, private readonly cdp: CDPSession) {}
	send(type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number): Promise<unknown> {
		return this.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: MIDDLE.x, y, id: 0 }] });
	}
	async drag(from: number, by: number, ms: number): Promise<void> {
		const steps = Math.max(3, Math.round(ms / 16));
		const start = Date.now();
		for (let i = 1; i <= steps; i += 1) {
			const wait = start + (ms * i) / steps - Date.now();
			if (wait > 0) {
				// playwright-determinism: allow (the pace of a hand is what is played here)
				await this.page.waitForTimeout(wait);
			}
			await this.send('touchMove', from + (by * i) / steps);
		}
	}
	async pull(px: number): Promise<void> {
		for (let left = Math.abs(px); left > 0; left -= 400) {
			const by = Math.sign(px) * Math.min(400, left);
			const from = MIDDLE.y - by / 2;
			await this.send('touchStart', from);
			await this.drag(from, by, 400);
			// Resting before the finger lifts: no glide.
			// playwright-determinism: allow (the pace of a hand is what is played here)
			await this.page.waitForTimeout(150);
			await this.send('touchEnd');
		}
		await settled(this.page, 400);
	}
	async push(up: boolean): Promise<void> {
		const by = (up ? 1 : -1) * 240;
		await this.send('touchStart', MIDDLE.y - by / 2);
		await this.drag(MIDDLE.y - by / 2, by, 240 / FLING);
		await this.send('touchEnd');
	}
}

class Script implements Mover {
	constructor(private readonly page: Page) {}
	private step(px: number): Promise<void> {
		return this.page.getByTestId('tl-scroll').evaluate((sc: HTMLElement, by: number) => void (sc.scrollTop -= by), px);
	}
	async pull(px: number): Promise<void> {
		for (let left = Math.abs(px); left > 0; left -= 200) {
			await this.step(Math.sign(px) * Math.min(200, left));
			// playwright-determinism: allow (the pace of a hand is what is played here)
			await this.page.waitForTimeout(60);
		}
		await settled(this.page, 400);
	}
	async push(up: boolean): Promise<void> {
		for (let i = 0; i < 12; i += 1) {
			await this.step(up ? 20 : -20);
			// playwright-determinism: allow (the pace of a hand is what is played here)
			await this.page.waitForTimeout(33);
		}
	}
}

/** The uppermost card that lies wholly between the header and the big button. */
const firstVisible = (page: Page, twoLines = false): Promise<string> =>
	page.evaluate(({ height, twoLines: long }) => {
		const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="tl-scroll"] [data-testid="tl-card"][data-card-id]')];
		const found = cards.find((el) => {
			const b = el.getBoundingClientRect();
			// One line is 22 px high.
			return b.top >= 80 && b.bottom <= height - 130 && (!long || (el.querySelector('h3')?.offsetHeight ?? 0) > 27);
		});
		if (!found?.dataset.cardId) throw new Error('no whole card on the screen');
		return found.dataset.cardId;
	}, { height: IPHONE.height, twoLines });

const count = async (page: Page): Promise<number> => Number(await page.getByTestId('tl-timeline').getAttribute('data-count'));

/** A found page with a preview picture; the web app serves the picture itself. */
const foundPage = (id: string, title: string): StoredEmbed => ({
	id, type: 'website', appId: 'web', skillId: 'website',
	content: {
		url: 'https://example.org/community-garden', title, description: 'A guide for the first season.', site_name: 'Guide',
		image: '/store-examples/community-garden-sunflower.webp', favicon: '/favicon.png', status: 'finished'
	}
});

/** Every second chat has a found picture, every sixth title needs two lines, and uploaded photos, which are
 * fetched and decrypted after the card is drawn, lie about two days apart all the way up. */
async function seed(page: Page): Promise<void> {
	const now = Math.floor(Date.now() / 1000);
	const chats: FinishedChat[] = Array.from({ length: 42 }, (_, i) => {
		const [title, category, icon] = TOPICS[i % TOPICS.length];
		const embeds = i % 2 ? [foundPage(randomUUID(), title)] : [];
		const found = embeds.map(({ id, type }) => `\`\`\`json\n${JSON.stringify({ type, embed_id: id })}\n\`\`\`\n\n`).join('');
		return { id: randomUUID(), title, icon, category, question: `${title}: what matters most?`, answer: `${found}Start small and take your time.`, at: now - (42 - i) * 9 * HOUR, embeds };
	});
	await storeFinishedChats(page, chats);
	const photoAt = (i: number): number => now - (PHOTOS - i) * 45 * HOUR - 2 * HOUR;
	const photos: PictureChat[] = await seedPictureChats(page, { kinds: Array(PHOTOS).fill('image'), at: photoAt });
	await setChatTimes(Object.fromEntries([...chats.map((chat) => [chat.id, chat.at]), ...photos.map((photo, i) => [photo.chatId, photoAt(i)])]));
}

/** Sends from the other device: a new chat, or one more message in `chatId`. */
async function send(composer: Page, chatId?: string): Promise<void> {
	await composer.goto(BASE || '/');
	if (chatId) {
		await composer.goto(`${BASE}/#chat-id=${chatId}`);
		await expect(composer.getByTestId('message-user').first()).toBeVisible({ timeout: 60_000 });
	} else await startNewChat(composer);
	const testMockMarker = withMockMarker('', 'follow_up_suggestions').trim();
	await sendMessage(composer, 'What is the capital of Japan?', undefined, undefined, 'arriving', { testMockMarker });
	await waitForAssistantMessage(composer, { which: 'last', contains: /Tokyo/, timeout: 60_000 });
}

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('timeline: an arriving chat does not move what a person looks at', async (
	{ page: composer, browser: chromium }: { page: Page; browser: Browser },
	testInfo: TestInfo
) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(composer);
	await seed(composer);
	await composer.goto(BASE || '/');
	await installE2EServerContentOverrideGate(composer, 'timeline-hold');
	const webkit: Browser = await launchWebkit();
	const results: Record<string, unknown>[] = [];

	try {
		for (const [engine, browser] of [['chromium', chromium], ['webkit', webkit]] as const) {
			const { context, page }: { context: { close(): Promise<void> }; page: Page } = await signedInDevice(browser, IPHONE);
			const finger = engine === 'chromium' ? new Finger(page, await page.context().newCDPSession(page)) : null;
			const mover: Mover = finger ?? new Script(page);
			const card = (id: string) => page.locator(`[data-testid="tl-scroll"] [data-testid="tl-card"][data-card-id="${id}"]`);
			const shoot = async (name: string): Promise<void> => {
				await testInfo.attach(`${engine}-${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
			};
			const note = (step: string, watch: Watch, more: Record<string, unknown>): void => {
				results.push({ engine, step, frames: watch.frames.length, ...more });
			};
			/** Waits until the page itself shows what was sent. */
			const arrived = async (before: number, id?: string): Promise<void> => {
				if (!id) await expect.poll(() => count(page), { timeout: 60_000 }).toBe(before + 1);
				else {
					await expect.poll(() => page.evaluate((chat) => (window as Watching).__watch?.states[chat]?.length ?? 0, id), { timeout: 60_000 }).toBeGreaterThan(1);
				}
				await settled(page, 1_500);
			};
			/** The hand really moved the list: Now is more than one screen below the lower edge. */
			const farUp = async (): Promise<void> => {
				const now = await page.locator('[data-testid="tl-scroll"] h2.nowh').boundingBox();
				expect(now?.y ?? 0, 'the list was pulled up').toBeGreaterThan(1.9 * IPHONE.height);
				await expect(page.getByTestId('tl-jump-now')).toHaveClass(/\bon\b/);
			};
			const twoScreensUp = async (): Promise<void> => {
				// A list that glided back to Now has no Now button: it is switched off there.
				await settled(page, 700);
				const jump = page.getByTestId('tl-jump-now');
				if (await jump.evaluate((el) => el.classList.contains('on'))) await jump.click();
				else await expect(page.locator('[data-testid="tl-scroll"] h2.nowh')).toBeInViewport();
				await settled(page, 700);
				await mover.pull(2 * IPHONE.height);
				await farUp();
			};

			page.setDefaultTimeout(30_000);
			await page.goto(`${BASE}/dev/timeline?day=day`);
			await expect(page.getByTestId('tl-timeline')).toHaveAttribute('data-ready', 'true', { timeout: 90_000 });
			await startWatch(page);
			await expect.poll(() => count(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(20);
			await settled(page, 2_000);
			const rest = await stopWatch(page);
			const ways = rest.frames.map((f) => `heading ${Math.round(f.now)}, end ${Math.round(f.end)}, list ${f.height}, older ${f.older}, ${f.large}`);
			note('coming to rest', rest, { seen: ways.filter((line, i) => line !== ways[i - 1]).slice(-40) });

			await test.step(`${engine}: at Now, a new chat arrives: still at Now`, async () => {
				const before = await count(page);
				await startWatch(page);
				await send(composer);
				await arrived(before);
				const watch = await stopWatch(page);
				// The list rests at Now when the heading stands at its place, or, with too little below
				// the heading to scroll that far, when the list stands at its lower end.
				const moved = Math.max(...watch.frames.map((f) => Math.min(Math.abs(f.now - NOW_TOP), Math.abs(f.end))));
				const seen = watch.frames.map((f) => `${f.large}, heading ${Math.round(f.now)}, end ${Math.round(f.end)}`);
				// Nothing stood under Now before; the heading has its place from the first frame with a large card.
				const headings = watch.frames.filter((f) => !f.large.endsWith('(0 px)')).map((f) => f.now);
				expect(headings.length, 'the new chat is the large card').toBeGreaterThan(0);
				const heading = Math.max(...headings) - Math.min(...headings);
				note('at Now, new chat', watch, { moved, heading, seen: seen.filter((line, i) => line !== seen[i - 1]) });
				await shoot('at-now');
				expect.soft(moved).toBeLessThanOrEqual(LIMIT_PX);
				// The large card keeps its height while the new chat gets its name.
				expect.soft(heading, 'the Now heading stands still').toBeLessThanOrEqual(LIMIT_PX);
			});

			// From here on every step starts two screens above Now.
			await mover.pull(2 * IPHONE.height);
			await farUp();
			for (const old of [false, true]) {
				await test.step(`${engine}: two screens up, ${old ? 'the first visible chat gets a message' : 'a new chat arrives'}`, async () => {
					if (old) await twoScreensUp();
					const id = old ? await firstVisible(page) : undefined;
					const before = await count(page);
					await shoot(old ? 'up-message-before' : 'up-new-before');
					await startWatch(page);
					await send(composer, id);
					await arrived(before, id);
					const watch = await stopWatch(page);
					note(old ? 'up, message' : 'up, new chat', watch, { moved: drift(watch), moments: moments(watch), states: id ? watch.states[id] : undefined });
					await shoot(old ? 'up-message-after' : 'up-new-after');
					expect.soft(drift(watch)).toBeLessThanOrEqual(LIMIT_PX);
					if (!id) return;
					// Back at Now, the chat stands there.
					await page.getByTestId('tl-jump-now').click();
					await expect(card(id)).toBeInViewport({ timeout: 10_000 });
					await expect(card(id)).toHaveCount(1);
				});
			}

			if (finger) {
				await test.step(`${engine}: the finger rests on the screen`, async () => {
					await twoScreensUp();
					await finger.send('touchStart', MIDDLE.y);
					await finger.drag(MIDDLE.y, 80, 200);
					// playwright-determinism: allow (the pace of a hand is what is played here)
					await page.waitForTimeout(200);
					const id = await firstVisible(page, true);
					const name = await card(id).locator('h3').innerText();
					await shoot('finger-down-before');
					await startWatch(page);
					await send(composer, id);
					await arrived(0, id);
					const watch = await stopWatch(page);
					const renamed = await card(id).locator('h3').innerText();
					expect.soft(renamed, 'the case is only judged with a new name').not.toBe(name);
					note('finger down, message', watch, { moved: drift(watch), name, renamed, moments: moments(watch) });
					await shoot('finger-down');
					expect.soft(drift(watch)).toBeLessThanOrEqual(LIMIT_PX);
					// The list still hangs on the finger.
					const top = async (): Promise<number> => (await card(id).boundingBox())?.y ?? NaN;
					const from = await top();
					await finger.drag(MIDDLE.y + 80, 60, 200);
					// playwright-determinism: allow (the pace of a hand is what is played here)
					await page.waitForTimeout(200);
					expect.soft(Math.abs((await top()) - from - 60)).toBeLessThanOrEqual(FINGER_PX);
					await finger.send('touchEnd');
				});
			}

			for (const old of [false, true]) {
				await test.step(`${engine}: while the list glides, ${old ? 'a visible chat gets a message' : 'a new chat arrives'}`, async () => {
					await twoScreensUp();
					const id = old ? await firstVisible(page) : undefined;
					const before = await count(page);
					await startWatch(page);
					let over = false;
					const sent = (async () => {
						await send(composer, id);
						if (!id) await expect.poll(() => count(page), { timeout: 60_000 }).toBe(before + 1);
						// playwright-determinism: allow (the list must keep gliding for a moment after the chat arrived)
						await page.waitForTimeout(1_000);
					})().finally(() => (over = true));
					for (let up = true; !over; up = !up) {
						await mover.push(up);
						// playwright-determinism: allow (the pace of a hand is what is played here)
						await page.waitForTimeout(700);
					}
					await sent;
					await settled(page, 500);
					const watch = await stopWatch(page);
					const { apart, lost, row, way } = gliding(watch);
					note(old ? 'gliding, message' : 'gliding, new chat', watch, { from: Math.round(watch.frames[0].end), to: Math.round(watch.frames.at(-1)?.end ?? NaN), apart, lost, row: Math.round(row), way: Math.round(way), largest: moments(watch).filter((line) => /: -?(4[5-9]|[5-9]\d|\d{3,})/.test(line)) });
					expect(way, 'the list was moving').toBeGreaterThan(2 * IPHONE.height);
					expect.soft(apart, 'cards moved against each other').toBeLessThanOrEqual(LIMIT_PX);
					expect.soft(lost, 'steps as long as a row').toEqual([]);
				});
			}
			await context.close();
		}
	} finally {
		await testInfo.attach('positions.json', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
		await webkit.close();
	}
});
