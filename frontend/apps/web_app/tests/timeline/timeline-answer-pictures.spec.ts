/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed chat only, no sound is played or recorded
/**
 * Every answer of an opened chat has its own picture above its words. Real signed-in account, real
 * stack; the answers come from the committed reply fixtures. Three questions one after the other,
 * the second with a photo: what stands above an earlier answer is written down in every drawn frame
 * and stays the same before, during and after the later answers; the place of a new picture is there
 * from the first word on, so the words do not move when it comes. After a reload only the
 * pictures near the screen are made, and making the others moves nothing.
 *
 * A second chat has two answers with a page made for them; a client stores it beforehand. The newer
 * page reaches this device late: its preview is never seen in the words, in no drawn frame, and the
 * words stay where they are when the picture comes.
 */
export {};
import type { Page, Route, TestInfo, WebSocketRoute } from '@playwright/test';

const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount, withMockMarker } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const PICTURE = path.resolve(__dirname, '../fixtures/golden_gate_bridge.jpg');
const SIZES = [
	['phone', { width: 390, height: 844 }],
	['tablet', { width: 820, height: 1180 }],
	['laptop', { width: 1280, height: 800 }]
] as const;
const PLACES = '[data-testid="tl-chat-picture"], [data-testid="tl-answer-picture"]';

/** What is seen above an answer: its uppermost layer. */
interface Place {
	answer: string;
	made: string;
	look: string;
	/** From the lower edge of the place to the answer's first word, undefined before there is one. */
	gap?: number;
	height: number;
}
type Watching = Window & { __readPlaces?: (selector: string) => Place[]; __places?: Place[][]; __stop?: boolean };

/** Reads every place; also runs inside the page for each frame. */
const readPlaces = (selector: string): Place[] =>
	[...document.querySelectorAll<HTMLElement>(selector)].map((el) => {
		const top = el.querySelector(':scope > .layer:last-of-type');
		const box = el.getBoundingClientRect();
		const words = el.nextElementSibling?.querySelector('[data-testid="tl-msg-assistant"]');
		return {
			answer: el.dataset.answer ?? '',
			made: el.dataset.made ?? '',
			look: top ? `${top.textContent?.replace(/\s+/g, ' ').trim()}|${top.innerHTML.match(/url\([^)]*\)/)?.[0] ?? ''}` : '',
			gap: words ? words.getBoundingClientRect().top - box.bottom : undefined,
			height: box.height
		};
	});
const places = (page: Page): Promise<Place[]> => page.evaluate(readPlaces, PLACES);

/** Writes down every frame until `stopWatching`; only changes are kept. */
async function startWatching(page: Page): Promise<void> {
	await page.evaluate(
		(selector) => {
			const own = window as Watching;
			const read = own.__readPlaces;
			if (!read) throw new Error('The reader of the places is not in the page');
			const seen: Place[][] = [];
			own.__places = seen;
			own.__stop = false;
			let last = '';
			const look = (): void => {
				const now = read(selector);
				const said = JSON.stringify(now);
				if (said !== last) seen.push(now);
				last = said;
				if (!own.__stop) requestAnimationFrame(look);
			};
			look();
		},
		PLACES
	);
}
const stopWatching = (page: Page): Promise<Place[][]> =>
	page.evaluate(() => {
		(window as Watching).__stop = true;
		return (window as Watching).__places ?? [];
	});

async function type(page: Page, words: string): Promise<void> {
	if (!(await page.getByTestId('tl-field').isVisible())) await page.getByTestId('tl-type').click();
	await expect(page.getByTestId('tl-field')).toBeFocused();
	await page.keyboard.press('ControlOrMeta+End');
	await page.keyboard.insertText(words);
}

/** The answer to the newest question is complete and its picture is made. */
async function answered(page: Page, count: number): Promise<Place> {
	await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(count, { timeout: 120_000 });
	await expect(page.getByTestId('tl-chat-working')).toBeHidden({ timeout: 90_000 });
	await expect.poll(async () => (await places(page)).at(-1)?.made, { timeout: 30_000, message: 'the newest answer gets its picture' }).toBeTruthy();
	const all = await places(page);
	expect(all, 'one place for every answer').toHaveLength(count);
	return all[count - 1];
}

/** While `frames` were drawn: earlier pictures stayed, and the new answer's words kept their distance. */
function expectCalm(frames: Place[][], earlier: Place[], newest: Place, step: string): void {
	expect(frames.length, `${step}: frames were written down`).toBeGreaterThan(1);
	for (const before of earlier) {
		const looks = new Set(frames.map((f) => f.find((p) => p.answer === before.answer)?.look ?? 'gone'));
		expect([...looks], `${step}: the picture of an earlier answer stays exactly as it is`).toEqual([before.look]);
	}
	const own = frames.flatMap((f) => f.filter((p) => p.answer === newest.answer && p.gap !== undefined));
	expect(own.some((p) => !p.made), `${step}: the place stands empty from the first word on`).toBe(true);
	expect(own.some((p) => p.made), `${step}: the picture comes later`).toBe(true);
	for (const key of ['gap', 'height'] as const) {
		const values = own.map((p) => p[key] ?? 0);
		expect(Math.max(...values) - Math.min(...values), `${step}: the words do not move when the picture comes (${key})`).toBeLessThanOrEqual(1);
	}
}

async function capture(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	for (const [device, size] of SIZES) {
		await page.setViewportSize(size);
		for (const colorScheme of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme });
			await expect.poll(() => page.getByTestId('tl-ready').evaluate((el: Element) => el.classList.contains('dark'))).toBe(colorScheme === 'dark');
			await page.waitForFunction(() =>
				document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity)
			);
			await testInfo.attach(`${name}-${device}-${colorScheme}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		}
	}
	await page.emulateMedia({ colorScheme: 'light' });
}

// contract-test: tooling
test('every answer keeps its own picture, whatever is asked later', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.addInitScript({ content: `window.__readPlaces = ${readPlaces.toString()};` });
	await page.setViewportSize({ width: 820, height: 1180 });
	await page.emulateMedia({ colorScheme: 'light' });
	await loginToTestAccount(page);
	await page.goto('/dev/timeline');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	const made: Place[] = [];
	let chatId = '';

	await test.step('the first answer has a picture made from its words', async () => {
		const ids = (): Promise<string[]> => page.getByTestId('tl-card').evaluateAll((els: Element[]) => els.map((el) => el.getAttribute('data-card-id') ?? ''));
		const before = await ids();
		await type(page, withMockMarker('What is the capital of Germany?', 'chat_flow_capital'));
		await page.getByTestId('tl-send').click();
		await expect.poll(async () => (chatId = (await ids()).find((id) => id && !before.includes(id)) ?? ''), { timeout: 60_000 }).not.toBe('');
		await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click();
		await expect(page.getByTestId('tl-chat')).toBeVisible();
		made.push(await answered(page, 1));
		expect(made[0].look).toContain('Berlin');
	});

	await test.step('a second question with a photo changes nothing above the first answer', async () => {
		// The card may have been opened while its question was still leaving: the field closes all the same.
		await expect(page.getByTestId('tl-type'), 'the empty field does not stay open over the chat').toBeVisible({ timeout: 30_000 });
		await startWatching(page);
		await page.getByTestId('tl-type').click();
		await page.getByTestId('tl-field-plus').click();
		await page.getByTestId('tl-plus-menu').locator('input[type="file"]').first().setInputFiles(PICTURE);
		await expect(page.locator('[data-testid="tl-field"] img')).toBeVisible();
		await page.getByTestId('tl-field').focus();
		await type(page, withMockMarker('Which conference fits this picture?', 'chat_recommendations'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(2, { timeout: 120_000 });
		const second = await answered(page, 2);
		expectCalm(await stopWatching(page), made, second, 'second answer');
		await expect(page.getByTestId('tl-msg-picture'), 'the photo stands in its message only').toHaveCount(1);
		expect(second.look, 'the photo of the question is not above the answer').not.toContain('url(');
		expect(second.look, 'nor are the words of the question').not.toContain('Which conference');
		expect(second.look).not.toBe(made[0].look);
		made.push(second);
	});

	await test.step('a third question leaves both as they are', async () => {
		await startWatching(page);
		await type(page, withMockMarker('And a quiet weekend after it?', 'chat_interrupt_followup'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(3, { timeout: 120_000 });
		const third = await answered(page, 3);
		expectCalm(await stopWatching(page), made, third, 'third answer');
		made.push(third);
		await capture(page, testInfo, 'three-answers');
	});

	await test.step('opened again: the same pictures, made only near the screen, and nothing moves', async () => {
		// Low, so that the first answer is more than a screen away.
		await page.setViewportSize({ width: 390, height: 480 });
		await page.goto(`/dev/timeline?card=${chatId}&mode=chat`);
		await expect(page.getByTestId('tl-chat-picture')).toHaveAttribute('data-made', /.+/, { timeout: 60_000 });
		await expect(page.getByTestId('tl-chat-picture'), 'the card opens into the newest answer').toHaveAttribute('data-answer', made[2].answer);
		await expect(page.getByTestId('tl-answer-picture')).toHaveCount(2);
		const opened = await places(page);
		expect(opened[0].made, 'a picture far from the screen is not made yet').toBe('');
		expect(opened[0].height, 'but it has its place').toBeGreaterThan(100);
		const thread = page.getByTestId('tl-chat-thread');
		const full = (): Promise<number> => thread.evaluate((el: Element) => [...el.children].filter((c) => !c.classList.contains('gap')).reduce((sum, c) => sum + c.getBoundingClientRect().height, 0));
		const before = await full();
		await thread.hover();
		await expect
			.poll(async () => {
				await page.mouse.wheel(0, -400);
				return (await places(page)).every((p) => p.made);
			}, { timeout: 30_000, message: 'the others are made when they come near' })
			.toBe(true);
		expect(Math.abs((await full()) - before), 'the chat is as long as before').toBeLessThanOrEqual(1);
		expect((await places(page)).map((p) => p.look), 'every answer has the picture it had').toEqual(made.map((p) => p.look));
		await capture(page, testInfo, 'opened-again');
	});
});

/** A page the assistant made for an answer. */
const page = (big: string, small: string): string =>
	`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#efe3cf;color:#2b2118;font-family:sans-serif}
main{padding:56px}b{display:block;font-size:150px;color:#8a3b1c}p{font-size:44px;margin:0}</style></head><body><main><b>${big}</b><p>${small}</p></main></body></html>`;
const madePage = (id: string, code: string): Record<string, unknown> => ({
	id, type: 'code', appId: 'code', skillId: 'code',
	content: { type: 'code', app_id: 'code', skill_id: 'code', language: 'html', code, filename: 'answer.html', status: 'finished' }
});
const withPage = (id: string, words: string): string => `${'```'}json\n${JSON.stringify({ type: 'code', embed_id: id })}\n${'```'}\n\n${words}`;

const isEmbed = (value: unknown, id: string): boolean => (value as { embed_id?: string } | null)?.embed_id === id;

/** Takes one embed out of a message of the sync, wherever it stands: in a list, under a name or by its id. */
function without(value: unknown, id: string): unknown {
	if (Array.isArray(value)) return value.filter((v) => !isEmbed(v, id)).map((v) => without(v, id));
	if (typeof value !== 'object' || value === null) return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([key, v]) => key !== id && !isEmbed(v, id))
			.map(([key, v]) => [key, without(v, id)])
	);
}

// contract-test: tooling
test('a page that arrives late is never seen in the words', async ({ page: tab }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(6 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const [chatId, older, newer]: string[] = [randomUUID(), randomUUID(), randomUUID()];
	await tab.setViewportSize({ width: 390, height: 844 });
	await tab.addInitScript({ content: `window.__readPlaces = ${readPlaces.toString()};` });
	/** Answers to a request for the newer page wait here until the test lets them go. */
	let held: (() => void)[] | null = [];
	/** Which messages named the newer page, for the report of a failed run. */
	const named: string[] = [];
	await tab.routeWebSocket(/\/v1\/ws(?:\?|$)/, (socket: WebSocketRoute) => {
		const server = socket.connectToServer();
		server.onMessage((frame) => {
			const text = frame.toString();
			if (!held || !text.includes(newer)) return socket.send(frame);
			const message = JSON.parse(text) as { type?: string; payload?: unknown };
			named.push(`${message.type ?? '?'}${isEmbed(message.payload, newer) ? ' (the page itself)' : ''}`);
			if (message.type === 'send_embed_data') held.push(() => socket.send(frame));
			else if (!isEmbed(message.payload, newer)) socket.send(JSON.stringify(without(message, newer)));
		});
	});
	// A page that did not come with the sync is fetched on its own.
	await tab.route((url: URL) => url.pathname.endsWith(`/embeds/${newer}`), async (route: Route) => {
		named.push(`${route.request().method()} on its own`);
		if (held) await new Promise<void>((resolve) => (held ? held.push(resolve) : resolve()));
		// The page may have been left while its request waited here.
		await route.continue().catch((error: unknown) => named.push(`its request had ended: ${error instanceof Error ? error.name : 'unknown'}`));
	});
	await loginToTestAccount(tab);
	await storeFinishedChats(tab, [
		{
			id: chatId, title: 'Two birthdays', question: 'When was Einstein born?', icon: 'calendar', category: 'general_knowledge',
			at: Math.floor(Date.now() / 1000) - 20,
			between: [
				{ role: 'assistant', content: withPage(older, 'Albert Einstein was born on 14 March 1879 in Ulm.') },
				{ role: 'user', content: 'And Marie Curie?' }
			],
			answer: withPage(newer, 'Marie Curie was born on 7 November 1867 in Warsaw.'),
			embeds: [madePage(older, page('1879', 'Ulm')), madePage(newer, page('1867', 'Warsaw'))]
		}
	]);
	const previews = tab.getByTestId('tl-chat-thread').getByTestId('embed-preview');

	await test.step('while the page is under way only its place and the words are there', async () => {
		// Only what the timeline itself asks for counts from here.
		held = [];
		await tab.goto(`/dev/timeline?card=${chatId}&mode=chat`);
		await expect(tab.getByTestId('tl-msg-assistant').last()).toBeVisible({ timeout: 60_000 });
		await startWatching(tab);
		await expect.poll(() => held?.length ?? 0, { timeout: 30_000, message: 'the missing page is asked for' }).toBeGreaterThan(0);
		await testInfo.attach('messages-with-the-page.txt', { body: named.join('\n'), contentType: 'text/plain' });
		await expect(tab.getByTestId('tl-chat-picture')).not.toHaveAttribute('data-made', /.+/);
		await expect(previews, 'no preview in the words while it is not known').toHaveCount(0);
		// The place is either plain or, where the card opened into it, its question is covered.
		const place = tab.getByTestId('tl-chat-picture');
		await expect
			.poll(async () => (await place.getByTestId('tl-card-pic').count()) - (await place.getByTestId('tl-picture-quiet').count()), 'no words of a question above the answer')
			.toBe(0);
		await testInfo.attach('page-under-way.png', { body: await tab.screenshot(), contentType: 'image/png' });
	});

	await test.step('its picture comes into the place and nothing moves', async () => {
		const waiting = held ?? [];
		held = null;
		for (const send of waiting) send();
		await expect(tab.getByTestId('tl-chat-picture')).toHaveAttribute('data-made', 'web_page', { timeout: 60_000 });
		await expect(previews).toHaveCount(0);
		const gaps = (await stopWatching(tab)).flatMap((f) => f.slice(-1)).flatMap((p) => (p.gap === undefined ? [] : [p.gap]));
		expect(Math.max(...gaps) - Math.min(...gaps), 'the words of the answer stay where they are').toBeLessThanOrEqual(1);
		await testInfo.attach('page-arrived.png', { body: await tab.screenshot(), contentType: 'image/png' });
	});

	await test.step('the page of the earlier answer is its picture too, and a tap opens the page itself', async () => {
		const earlier = tab.getByTestId('tl-answer-picture');
		await earlier.scrollIntoViewIfNeeded();
		await expect(earlier).toHaveAttribute('data-made', 'web_page', { timeout: 60_000 });
		await expect(previews).toHaveCount(0);
		await testInfo.attach('two-pages.png', { body: await tab.screenshot(), contentType: 'image/png' });
		await earlier.click();
		await expect(tab.getByTestId('tl-embed-full')).toBeVisible();
		await testInfo.attach('earlier-page-open.png', { body: await tab.screenshot(), contentType: 'image/png' });
	});
});
