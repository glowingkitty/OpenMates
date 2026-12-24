/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent timeline
/**
 * /dev/timeline with a thousand chats in Safari's engine, iPhone, iPad and laptop size: how fast the stored
 * cards are there again, and whether the list runs smoothly from Now to the oldest chat. Also
 * the look, light and dark: a picture on every card, whole titles, nothing that moves sideways.
 *
 * Real: login, sync, encryption, decryption and drawing. Not real: most chats are copies made in the
 * disposable database (helpers/copy-chats.ts), and the list is moved by a script at the speed of a
 * finger, because Playwright's Safari has no finger. Its engine on a shared Linux machine draws
 * slower than a phone: the numbers compare one version with another, they are not a phone's.
 */
export {};
import type { Browser, Page, TestInfo } from '@playwright/test';
import type { Device } from './helpers/webkit-devices';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { seedEveryday } = require('./helpers/seed-everyday');
const { growAccount } = require('./helpers/copy-chats');
const { settled } = require('./helpers/settled');
const { IPHONE, IPAD, LAPTOP, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');

const { email, password, otpKey } = getTestAccount();
const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
const TOTAL = 1000;
/** A quick finger: about three phone screens a second. */
const SPEED_PX_PER_S = 2500;
const SCROLL_MAX_MS = 90_000;

test.describe.configure({ retries: 0 });

/** Notes when the first card stands in the page, from the start of the load. */
const NOTE_FIRST_CARD = () => {
	const marks = window as unknown as { tlFirstCard?: number };
	const look = () => {
		if (document.querySelector('[data-testid="tl-card"]')) marks.tlFirstCard = performance.now();
		else requestAnimationFrame(look);
	};
	look();
};

/** Counts what the page sends: requests and socket messages, in total and in the busiest second. */
function countTraffic(page: Page): () => { sent: number; peakPerSecond: number } {
	const times: number[] = [];
	page.on('request', (request) => {
		if (!request.url().startsWith('blob:') && !request.url().startsWith('data:')) times.push(Date.now());
	});
	page.on('websocket', (socket) => socket.on('framesent', () => times.push(Date.now())));
	return () => {
		const seconds = new Map<number, number>();
		for (const time of times.splice(0)) seconds.set(Math.floor(time / 1000), (seconds.get(Math.floor(time / 1000)) ?? 0) + 1);
		const counts = [...seconds.values()];
		return { sent: counts.reduce((sum, n) => sum + n, 0), peakPerSecond: Math.max(0, ...counts) };
	};
}

interface Run {
	frames: number;
	/** Frames that took longer than two at 60 a second. */
	late: number;
	longestMs: number;
	reachedTop: boolean;
	cards: number;
}

/** Moves the list upwards at one speed until its top, or until the time is over. */
const runUp = (page: Page): Promise<Run> =>
	page.evaluate(
		([speed, max]: number[]) =>
			new Promise<Run>((resolve, reject) => {
				const list = document.querySelector<HTMLElement>('[data-testid="tl-scroll"]');
				if (!list) return reject(new Error('the list to scroll is not in the page'));
				const start = performance.now();
				const steps: number[] = [];
				let last = start;
				let still = 0;
				const step = (now: number) => {
					const took = now - last;
					last = now;
					if (took > 0) steps.push(took);
					const before = list.scrollTop;
					list.scrollTop = before - (speed * took) / 1000;
					still = before <= 1 ? still + took : 0;
					// At the top for two seconds: nothing older is coming any more.
					if (still > 2000 || now - start > max) {
						resolve({
							frames: steps.length,
							late: steps.filter((ms) => ms > 34).length,
							longestMs: Math.round(Math.max(...steps)),
							reachedTop: still > 2000,
							cards: document.querySelectorAll('[data-testid="tl-card"]').length
						});
					} else requestAnimationFrame(step);
				};
				requestAnimationFrame(step);
			}),
		[SPEED_PX_PER_S, SCROLL_MAX_MS]
	);

/** Milliseconds until every card on the screen shows its picture; the cards still without one after 15 s. */
const picturesAfterStop = (page: Page): Promise<{ ms: number; without: number; cards: number }> =>
	page.evaluate(
		() =>
			new Promise<{ ms: number; without: number; cards: number }>((resolve) => {
				const start = performance.now();
				const look = () => {
					const seen = [...document.querySelectorAll('[data-testid="tl-card"] [data-testid="tl-card-pic"]')].filter((el) => {
						const box = el.getBoundingClientRect();
						return box.bottom > 0 && box.top < innerHeight && box.right > 0 && box.left < innerWidth;
					});
					const without = seen.filter((el) => !el.hasAttribute('data-picture')).length;
					const ms = Math.round(performance.now() - start);
					if ((seen.length && !without) || ms > 15_000) resolve({ ms, without, cards: seen.length });
					else requestAnimationFrame(look);
				};
				look();
			})
	);

async function shoot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	const path = testInfo.outputPath(`${name}.png`);
	await page.screenshot({ path });
	await testInfo.attach(`${name}.png`, { path, contentType: 'image/png' });
}

/** Width the page can be pushed sideways, and the cards whose title loses words. */
const shape = (page: Page): Promise<{ sideways: number; cards: number; cut: number }> =>
	page.evaluate(() => {
		const list = document.querySelector<HTMLElement>('[data-testid="tl-scroll"]');
		if (!list) throw new Error('the list to scroll is not in the page');
		const root = document.documentElement;
		const titles = [...list.querySelectorAll<HTMLElement>('[data-testid="tl-card"] h3')].filter((el) => {
			const box = el.getBoundingClientRect();
			return box.bottom > 0 && box.top < innerHeight;
		});
		return {
			sideways: Math.max(root.scrollWidth - root.clientWidth, list.scrollWidth - list.clientWidth),
			cards: titles.length,
			cut: titles.filter((el) => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1).length
		};
	});

/** The list at Now and two screens further up in one look. */
async function lookAt(page: Page, device: Device, theme: 'light' | 'dark', testInfo: TestInfo) {
	await page.goto(`${BASE}/dev/timeline?day=day&theme=${theme}`);
	await expect(page.getByTestId('tl-card').first()).toBeVisible({ timeout: 90_000 });
	// The page only names its dark look.
	await expect(page.locator('[data-testid="tl-ready"][data-theme="dark"]')).toHaveCount(theme === 'dark' ? 1 : 0);
	await settled(page, 2_000, 20_000);
	await shoot(page, testInfo, `${device.name}-${theme}-now`);
	await page.getByTestId('tl-scroll').evaluate((list) => {
		list.scrollTop -= list.clientHeight * 2;
	});
	const pictures = await picturesAfterStop(page);
	await settled(page, 1_000, 10_000);
	await shoot(page, testInfo, `${device.name}-${theme}-further-up`);
	const look = { look: `${device.name} ${theme}`, pictures, ...(await shape(page)) };
	console.log(`[timeline-many] ${JSON.stringify(look)}`);
	return look;
}

async function measure(browser: Browser, device: Device, testInfo: TestInfo) {
	const { context, page }: Awaited<ReturnType<typeof signedInDevice>> = await signedInDevice(browser, device);
	try {
		const traffic = countTraffic(page);
		await page.addInitScript(NOTE_FIRST_CARD);
		const firstCard = async (): Promise<number> => {
			await expect(page.getByTestId('tl-card').first()).toBeVisible({ timeout: 90_000 });
			return Math.round(await page.evaluate(() => (window as unknown as { tlFirstCard: number }).tlFirstCard));
		};
		await page.goto(`${BASE}/dev/timeline?day=day`);
		const firstVisitMs = await firstCard();
		await settled(page, 4_000, 60_000);
		const loading = traffic();
		await page.reload();
		const againMs = await firstCard();
		await settled(page, 2_000, 20_000);
		await shoot(page, testInfo, `${device.name}-now`);
		traffic();
		const up = await runUp(page);
		const scrolling = traffic();
		const stopped = await picturesAfterStop(page);
		await shoot(page, testInfo, `${device.name}-oldest`);
		const looks = [await lookAt(page, device, 'light', testInfo), await lookAt(page, device, 'dark', testInfo)];
		const result = { device: device.name, firstVisitMs, againMs, loading, up, scrolling, stopped, looks };
		console.log(`[timeline-many] ${JSON.stringify(result)}`);
		return result;
	} finally {
		await context.close();
	}
}

// contract-test: tooling
test('timeline with a thousand chats: stored cards at once, a list that runs and pictures where it stops', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(26 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const seeded = await seedEveryday(page);
	await growAccount(seeded.chats.map((chat: { id: string }) => chat.id).reverse(), TOTAL, 300);
	await page.close();
	const browser: Browser = await launchWebkit();
	try {
		const results = [];
		for (const device of [IPHONE, IPAD, LAPTOP] as Device[]) results.push(await measure(browser, device, testInfo));
		await testInfo.attach('many-chats.json', { body: JSON.stringify(results, null, '\t'), contentType: 'application/json' });
		for (const { device, againMs, up, stopped, looks } of results) {
			expect.soft(up.cards, `${device}: cards in the list`).toBeGreaterThanOrEqual(TOTAL);
			expect.soft(up.reachedTop, `${device}: the oldest chat is reached`).toBe(true);
			expect.soft(stopped.without, `${device}: cards without a picture`).toBe(0);
			expect.soft(againMs, `${device}: stored cards after a reload`).toBeLessThan(5_000);
			for (const { look, pictures, sideways, cards, cut } of looks) {
				expect.soft(pictures.without, `${look}: cards without a picture`).toBe(0);
				expect.soft(sideways, `${look}: pixels the page moves sideways`).toBeLessThanOrEqual(0);
				expect.soft(cards, `${look}: titles on the screen`).toBeGreaterThan(0);
				expect.soft(cut, `${look}: titles cut off`).toBe(0);
			}
		}
	} finally {
		await browser.close();
	}
});
