/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed chat only, no sound is played or recorded
/**
 * An answer with more than sentences has its own picture above its words, one of plain sentences has
 * none. Real signed-in account, real stack; three stored answers, then two new ones from the committed
 * reply fixtures, the first with a photo: what stands above an earlier answer is written down in every
 * drawn frame and stays the same before, during and after the later answers. After a reload only the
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

/** The newest question has its complete answer. */
async function answered(page: Page, count: number): Promise<void> {
	await expect(page.getByTestId('tl-msg-assistant')).toHaveCount(count, { timeout: 120_000 });
	await expect(page.getByTestId('tl-chat-working')).toBeHidden({ timeout: 90_000 });
}

/** While `frames` were drawn: the pictures stayed, and the plain sentences of the new answer never got one. */
function expectCalm(frames: Place[][], earlier: Place[], step: string): void {
	expect(frames.length, `${step}: frames were written down`).toBeGreaterThan(0);
	for (const before of earlier) {
		const looks = new Set(frames.map((f) => f.find((p) => p.answer === before.answer)?.look ?? 'gone'));
		expect([...looks], `${step}: the picture of an earlier answer stays exactly as it is`).toEqual([before.look]);
	}
	expect(Math.max(...frames.map((f) => f.length)), `${step}: an answer of plain sentences has no place for a picture`).toBe(earlier.length);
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
test('an answer keeps its own picture, whatever is asked later', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(10 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.addInitScript({ content: `window.__readPlaces = ${readPlaces.toString()};` });
	await page.setViewportSize({ width: 820, height: 1180 });
	await page.emulateMedia({ colorScheme: 'light' });
	await loginToTestAccount(page);
	await page.goto('/dev/timeline?day=day');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });
	const chatId = randomUUID();
	const helper = await page.context().newPage();
	await storeFinishedChats(helper, [
		{
			id: chatId, title: 'A new worktop', question: 'Oak or stone for the worktop?', icon: 'scale', category: 'maker_prototyping',
			at: Math.floor(Date.now() / 1000) - 60,
			between: [
				{ role: 'assistant', content: 'Compared:\n\n| | Oak | Stone |\n|---|---|---|\n| Price | medium | high |\n| Hot pans | no | yes |\n| Care | oil | none |' },
				{ role: 'user', content: 'Which one feels warmer?' },
				{ role: 'assistant', content: 'Oak does. Wood takes on the warmth of the room, and stone stays cool all year.' },
				{ role: 'user', content: 'How do I oil it?' }
			],
			answer: 'Like this:\n\n1. Sand it lightly.\n2. Rub in the oil.\n3. Wipe off the rest.\n4. Let it dry overnight.',
			embeds: []
		}
	]);
	await helper.close();
	let made: Place[] = [];

	await test.step('a table and steps have a picture, plain sentences between them have none', async () => {
		await page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first().click({ timeout: 60_000 });
		await expect(page.getByTestId('tl-chat')).toBeVisible();
		await answered(page, 3);
		await expect.poll(async () => (await places(page)).filter((p) => p.made).length, { timeout: 30_000 }).toBe(2);
		made = await places(page);
		expect(made).toHaveLength(2);
		expect(made[0].look).toContain('Stone');
		expect(made[1].look).toContain('Rub in the oil');
		const plain = page.getByTestId('tl-answer-bubble').nth(1);
		await expect(plain).toContainText('Wood takes on the warmth');
		await expect(plain.getByTestId(/^tl-(chat|answer)-picture$/)).toHaveCount(0);
	});

	await test.step('a new question with a photo changes no picture', async () => {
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
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(4, { timeout: 120_000 });
		await answered(page, 4);
		expectCalm(await stopWatching(page), made, 'fourth answer');
		await expect(page.getByTestId('tl-msg-picture'), 'the photo stands in its message only').toHaveCount(1);
	});

	await test.step('nor does another one', async () => {
		await startWatching(page);
		await type(page, withMockMarker('And a quiet weekend after it?', 'chat_interrupt_followup'));
		await page.getByTestId('tl-send').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveCount(5, { timeout: 120_000 });
		await answered(page, 5);
		expectCalm(await stopWatching(page), made, 'fifth answer');
		await capture(page, testInfo, 'five-answers');
	});

	await test.step('opened again: the same pictures, made only near the screen, and nothing moves', async () => {
		// Low, so that the first answer is more than a screen away.
		await page.setViewportSize({ width: 390, height: 480 });
		await page.goto(`/dev/timeline?day=day&card=${chatId}&mode=chat`);
		await expect(page.getByTestId('tl-chat-picture'), 'the newest picture').toHaveAttribute('data-answer', made[1].answer, { timeout: 60_000 });
		await expect(page.getByTestId('tl-answer-picture')).toHaveCount(1);
		await answered(page, 5);
		const opened = await places(page);
		expect(opened[0].made, 'a picture far from the screen is not made yet').toBe('');
		expect(opened[0].height, 'but it has its place').toBeGreaterThan(100);
		const thread = page.getByTestId('tl-chat-thread');
		// Words far from the screen are laid out only when they come near, in the app too; all the rest has its height from the start.
		const full = (): Promise<number> => thread.evaluate((el: Element) => {
			const height = (all: Iterable<Element>): number => [...all].reduce((sum, c) => sum + c.getBoundingClientRect().height, 0);
			return height([...el.children].filter((c) => !c.classList.contains('gap'))) - height(el.querySelectorAll('[data-testid="message-content"]'));
		});
		const before = await full();
		await thread.hover();
		await expect
			.poll(async () => {
				await page.mouse.wheel(0, -400);
				return (await places(page)).every((p) => p.made);
			}, { timeout: 30_000, message: 'the others are made when they come near' })
			.toBe(true);
		expect(Math.abs((await full()) - before), 'besides its words the chat is as long as before').toBeLessThanOrEqual(1);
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
		await tab.goto(`/dev/timeline?day=day&card=${chatId}&mode=chat`);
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

	await expect(tab.getByTestId('tl-msg-steps'), 'a page that is only the picture is no step').toHaveCount(0);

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

// contract-test: tooling
test('Code is a step only when it was used for the question', async ({ page: tab }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(5 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const [chatId, drawn, script]: string[] = [randomUUID(), randomUUID(), randomUUID()];
	await tab.setViewportSize({ width: 390, height: 844 });
	await loginToTestAccount(tab);
	await storeFinishedChats(tab, [
		{
			id: chatId, title: 'Adding numbers', question: 'Who was Gauss?', icon: 'calculator', category: 'general_knowledge',
			at: Math.floor(Date.now() / 1000) - 20,
			between: [
				{ role: 'assistant', content: withPage(drawn, 'Carl Friedrich Gauss was a mathematician, born in 1777.') },
				{ role: 'user', content: 'Write a script that adds the numbers from 1 to 100' }
			],
			answer: withPage(script, 'It prints 5050.'),
			embeds: [
				madePage(drawn, page('1777', 'Braunschweig')),
				{
					id: script, type: 'code', appId: 'code', skillId: 'code',
					content: { type: 'code', app_id: 'code', skill_id: 'code', language: 'python', code: 'print(sum(range(1, 101)))', filename: 'sum.py', status: 'finished' }
				}
			]
		}
	]);
	await tab.goto(`/dev/timeline?day=day&card=${chatId}&mode=chat`);
	const answers = tab.getByTestId('tl-answer-bubble');
	const [aboutGauss, withScript] = [answers.filter({ hasText: 'mathematician' }), answers.filter({ hasText: 'It prints 5050.' })];

	await test.step('the script was asked for: its step stays', async () => {
		await expect(withScript.getByTestId('tl-steps-line')).toHaveText(/^\s*Used the Code app\s*$/i, { timeout: 60_000 });
		await testInfo.attach('code-was-used.png', { body: await tab.screenshot(), contentType: 'image/png' });
	});
	await test.step('the page only stands above its answer: no step', async () => {
		await aboutGauss.scrollIntoViewIfNeeded();
		await expect(aboutGauss.locator('[data-made="web_page"]')).toBeVisible({ timeout: 60_000 });
		await expect(aboutGauss.getByTestId('tl-msg-steps')).toHaveCount(0);
		await expect(aboutGauss).not.toContainText('Used');
		await testInfo.attach('code-only-drew.png', { body: await tab.screenshot(), contentType: 'image/png' });
	});
});
