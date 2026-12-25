/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): a project with 300 chats opens with the newest ones and draws,
 * names and asks for only what is near the screen, on a phone and on a laptop.
 */
export {};
import type { Page, Request } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { attachShot, openTimeline } = require('./helpers/shoot-state');
const { seedManyChats } = require('./helpers/seed-many-chats');

const { email, password, otpKey } = getTestAccount();
const COUNT = 300;
const PROJECT = 'House by the lake';
const SCREENS = [
	{ name: 'phone', size: { width: 390, height: 844 } },
	{ name: 'laptop', size: { width: 1280, height: 800 } }
];
/** The screen, one height before and one after it, two cards in a row. */
const MOST_DRAWN = 60;

test.describe.configure({ retries: 0 });
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-project-many-chats.spec.ts'));

/** The chats this page asks the server for, one entry per request. */
function askedChats(page: Page): string[][] {
	const asked: string[][] = [];
	page.on('request', (request: Request) => {
		if (new URL(request.url()).pathname.endsWith('/v1/chats/metadata/batch')) asked.push(request.postDataJSON().chat_ids);
	});
	return asked;
}

// contract-test: tooling
test('timeline: a project with 300 chats draws and asks for only what is near the screen', async ({ page }: { page: Page }) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const { projectId, chats }: { projectId: string; chats: { id: string; title: string }[] } = await seedManyChats(page, PROJECT, COUNT);
	const titleOf = new Map(chats.map((c) => [c.id, c.title]));
	const asked = askedChats(page);
	// Every text a card shows, also for a moment: never the app's own mark for a text without its key.
	await page.addInitScript(() => {
		const marks: string[] = ((window as unknown as { cardMarks: string[] }).cardMarks = []);
		new MutationObserver(() => {
			for (const card of document.querySelectorAll('[data-testid="tl-project-chat"]'))
				if (card.textContent?.includes('[')) marks.push(card.textContent.trim());
		}).observe(document, { subtree: true, childList: true, characterData: true });
	});
	const marksShown = () => page.evaluate(() => (window as unknown as { cardMarks: string[] }).cardMarks);
	const cards = page.getByTestId('tl-project-chat');
	const scroller = page.getByTestId('tl-project');

	/** Every drawn card has the title of its own chat, and together they are one piece of the list. */
	const rightCards = async (where: string): Promise<string[]> => {
		const read = () => cards.evaluateAll((all) => all.map((el) => ({ id: el.getAttribute('data-chat-id') ?? '', title: el.querySelector('h3')?.textContent ?? '' })));
		await expect.poll(async () => (await read()).filter((c) => c.title !== titleOf.get(c.id)), { message: `titles ${where}`, timeout: 60_000 }).toEqual([]);
		const ids = (await read()).map((c) => c.id);
		const first = chats.findIndex((c) => c.id === ids[0]);
		expect(ids, `newest first ${where}`).toEqual(chats.slice(first, first + ids.length).map((c) => c.id));
		expect(ids.length, `drawn cards ${where}`).toBeGreaterThan(3);
		expect(ids.length, `drawn cards ${where}`).toBeLessThanOrEqual(MOST_DRAWN);
		return ids;
	};
	const scrollTo = (part: number) => scroller.evaluate((el, p) => void (el.scrollTop = (el.scrollHeight - el.clientHeight) * p), part);
	const place = () => scroller.evaluate((el) => ({ top: Math.round(el.scrollTop), length: el.scrollHeight }));

	for (const { name, size } of SCREENS) {
		await page.setViewportSize(size);
		asked.length = 0;
		await openTimeline(page, `view=project&project=${encodeURIComponent(projectId)}&theme=light`, 'tl-project');
		await expect(cards.first(), 'the newest chat is the first').toHaveAttribute('data-chat-id', chats[0].id, { timeout: 60_000 });
		const opening = await rightCards(`${name} on opening`);
		expect(opening[0]).toBe(chats[0].id);
		console.log(`[many-chats] ${name} opening: ${opening.length} cards, ${asked.length} title requests, ${asked.flat().length} chats asked`);
		await attachShot(page, `many-chats-${name}-open`);
		const { length } = await place();

		// ── Far down: chats this device does not have ──
		await scrollTo(0.8);
		await expect.poll(async () => (await cards.first().getAttribute('data-chat-id')) !== chats[0].id, { timeout: 30_000 }).toBe(true);
		const down = await rightCards(`${name} further down`);
		await scrollTo(1);
		await expect(cards.last(), 'the oldest chat is the last').toHaveAttribute('data-chat-id', chats[COUNT - 1].id, { timeout: 30_000 });
		await rightCards(`${name} at the end`);
		await attachShot(page, `many-chats-${name}-end`);
		expect((await place()).length, 'the page keeps its length').toBe(length);
		console.log(`[many-chats] ${name} after scrolling: ${asked.length} title requests, ${asked.flat().length} chats asked`);
		const once = asked.flat();
		expect(new Set(once).size, 'no chat is asked for twice').toBe(once.length);
		expect(once.length, 'only chats that were near the screen').toBeLessThanOrEqual(3 * MOST_DRAWN);

		// ── An opened chat and back: the same place ──
		await scrollTo(0.8);
		await expect(cards.first()).toHaveAttribute('data-chat-id', down[0], { timeout: 30_000 });
		const before = await place();
		await page.locator(`[data-testid="tl-project-chat"][data-chat-id="${down[Math.floor(down.length / 2)]}"]`).click();
		await expect(page.getByTestId('tl-card-screen')).toBeVisible({ timeout: 30_000 });
		await page.getByTestId('tl-card-screen').getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toHaveCount(0);
		expect(await place(), 'back at the same place').toEqual(before);
		await rightCards(`${name} after going back`);
		expect(await marksShown(), 'no card shows a mark instead of words').toEqual([]);
	}

	// ── Left while titles are asked for: nothing more is asked ──
	await scrollTo(0.5);
	await page.getByTestId('tl-back').click();
	await expect(scroller).toHaveCount(0);
	await page.waitForTimeout(1_000); // playwright-determinism: allow - lets a request already on its way start before counting
	const left = asked.length;
	await page.waitForTimeout(3_000); // playwright-determinism: allow - the absence of requests is measured while the time passes
	expect(asked.length, 'nothing is asked for after leaving').toBe(left);
});
