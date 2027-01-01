/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=reading stored chats, no sound is played or recorded
/**
 * How an opened chat reads: a long answer with a list and a table, and an answer made with a skill
 * whose results are not shown, on phone, iPad and laptop, light and dark. The chats are stored by a
 * client with their own keys and then synced and decrypted by the page; no inference runs.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';
import type { FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const SIZES = [['phone', { width: 390, height: 844 }], ['ipad', { width: 820, height: 1180 }], ['laptop', { width: 1280, height: 800 }]] as const;

const LONG = `Yes, all three work for people who cook every day, but they ask for different care.

| | Oak | Laminate | Stone |
|---|---|---|---|
| Price | medium | low | high |
| Hot pans | no | no | yes |
| Scratches | can be sanded | stay | rare |
| Care | oil twice a year | none | seal now and then |

## Before you order

- Measure at three heights, old walls are rarely straight.
- Ask whether the cut-out for the sink is included.
- Look at a sample in the evening light of your own kitchen.
- Plan a strip of steel or stone beside the stove.

The cut list for the saw, as one line of code:

\`\`\`sh
cut --length 2400 --width 620 --depth 38 --edge rounded --hole sink:560x480 --hole stove:560x490 --finish oil
\`\`\`

## What I would do

I would take **stone beside the stove** and **oak everywhere else**. The oak feels warm and small scratches can be sanded away, and the stone takes the hot pans.

If the budget is tight, a good laminate with a thick edge is the honest choice. It lasts about ten years, and you can replace it later without touching the cupboards.`;

/** Six columns with long words: more than a phone has room for at the normal size. */
const WIDE = `Here is the whole week for the six rooms.

| Room | Monday | Wednesday | Thursday | Saturday | Responsible |
|---|---|---|---|---|---|
| Kitchen | worktops | electricity | tiles | cleaning | Alexandra |
| Bathroom | plumbing | waterproofing | tiles | ventilation | Maximilian |
| Living room | floorboards | plastering | painting | furniture | Alexandra |

The bathroom decides the order: nothing else can start before the plumbing is done.`;

const SKILL_ID = randomUUID();
const WITH_SKILL = [
	'```json\n' + JSON.stringify({ type: 'app_skill_use', embed_id: SKILL_ID }) + '\n```',
	'Three trains leave after breakfast. The 9:14 is the calmest: one change, twelve minutes on the same platform.',
	'- [!](embed:morning-train-k8D)\n- [!](embed:late-train-p2A)',
	'The [10:02](embed:late-train-p2A) is faster, but you change twice. Reserve a seat for Friday, those trains fill up.'
].join('\n\n');

const train = (departure: string, arrival: string, duration: string, stops: number, total_price: string) => ({
	origin: 'Lakeside Hbf', destination: 'Coast Hbf', departure: `2026-12-26T${departure}:00`, arrival: `2026-12-26T${arrival}:00`, duration, stops, total_price, currency: 'EUR'
});
const TRAINS = [train('09:14', '12:02', '2h 48m', 1, '39'), train('10:02', '12:31', '2h 29m', 2, '45'), train('11:14', '14:02', '2h 48m', 1, '39')];

/** The app's note on advice stands right below the last sentence, as the server writes it. */
const LAST = 'Stop when something hurts, and ask a doctor if it stays.';
const WITH_NOTE = `Turn your head slowly to each side and hold it for ten seconds.\n\n${LAST}\n---\n*⚠️ This is educational information only and not medical advice.*`;

/** A long chat of sentences only, whose newest answer is taller than the screen. */
const BEGINNING = 'Start with the bed nearest to the house, so you see it every day.';
const SENTENCES = [BEGINNING, ...Array.from({ length: 16 }, (_, i) => `Bed ${i + 1} needs loose soil, a little compost and water in the evening. Leave a hand's width between the plants, and pull the weeds while they are small.`)].join('\n\n');

const at = Math.floor(Date.now() / 1000) - 900;
const GARDEN: FinishedChat = {
	id: randomUUID(), model: 'Claude Haiku 5.5', title: 'A garden from nothing', question: 'We have a new garden. What first?', icon: 'leaf', category: 'general_knowledge', answer: SENTENCES, at: at + 120, embeds: [],
	between: Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? ('user' as const) : ('assistant' as const), content: i % 2 ? `And what about bed ${i}?` : `Bed ${i + 1} can wait until spring. Cover it with leaves for now.` }))
};
const CHATS: FinishedChat[] = [
	{
		id: randomUUID(), title: 'Stiff neck in the morning', question: 'What helps against a stiff neck?', icon: 'heart', category: 'medical_health', answer: WITH_NOTE, at: at - 120, embeds: [],
		events: [{ type: 'focus_mode_deactivated', focus_id: 'health-example', app_id: 'health' }]
	},
	{ id: randomUUID(), title: 'Week plan for six rooms', question: 'Who does what in which room this week?', icon: 'calendar', category: 'maker_prototyping', answer: WIDE, at: at - 60, embeds: [] },
	{ id: randomUUID(), model: 'Claude Sonnet 5.6', title: 'Three worktops compared', question: 'Oak, laminate or stone for the worktop? We cook a lot.', icon: 'scale', category: 'maker_prototyping', answer: LONG, at, embeds: [] },
	{
		id: randomUUID(), title: 'Train to the coast', question: 'Which train takes us to the coast on Friday morning?', icon: 'train-front', category: 'general_knowledge', answer: WITH_SKILL, at: at + 60,
		embeds: [{ id: SKILL_ID, type: 'app_skill_use', appId: 'travel', skillId: 'search_connections', content: { app_id: 'travel', skill_id: 'search_connections', query: 'Friday morning, to the coast', result_count: 3, results: TRAINS, status: 'finished' } }]
	}
];

async function looks(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	for (const [device, size] of SIZES) {
		await page.setViewportSize(size);
		for (const look of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: look });
			await expect.poll(() => page.getByTestId('tl-ready').evaluate((el: Element) => el.classList.contains('dark'))).toBe(look === 'dark');
			await settled(page);
			const picture = testInfo.outputPath(`${name}-${device}-${look}.png`);
			await page.screenshot({ path: picture });
			await testInfo.attach(`${name}-${device}-${look}.png`, { path: picture, contentType: 'image/png' });
		}
	}
	await page.emulateMedia({ colorScheme: 'light' });
}

/** Question and answer are bubbles with a tail in their own colour, and all of an answer is inside its bubble. `wide`: the answer has a table. */
async function expectBubbles(page: Page, wide: boolean): Promise<void> {
	for (const [device, size] of SIZES) {
		await page.setViewportSize(size);
		for (const look of ['light', 'dark'] as const) {
			await page.emulateMedia({ colorScheme: look });
			await expect.poll(() => page.getByTestId('tl-ready').evaluate((el: Element) => el.classList.contains('dark'))).toBe(look === 'dark');
			await settled(page);
			const seen = await page.getByTestId('tl-chat-thread').evaluate((list: Element) => {
				const at = (id: string, inside: Element = list): DOMRect | undefined => inside.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect();
				const me = list.querySelector('[data-testid="tl-msg-user"]');
				const answer = list.querySelector('[data-testid="tl-answer-bubble"]');
				if (!me || !answer) throw new Error('A bubble is missing');
				const box = answer.getBoundingClientRect();
				const parts = ['tl-chat-picture', 'tl-msg-steps', 'tl-msg-assistant', 'tl-msg-model', 'tl-msg-copy'].flatMap((id) => at(id, answer) ?? []);
				const tail = (el: Element, side: string): { colour: string; right: string; left: string; bottom: string } => {
					const s = getComputedStyle(el, side);
					return { colour: s.backgroundColor, right: s.right, left: s.left, bottom: s.bottom };
				};
				return {
					me: { width: me.getBoundingClientRect().width, right: me.getBoundingClientRect().right, colour: getComputedStyle(me).backgroundColor, tail: tail(me, '::after') },
					answer: { width: box.width, right: box.right, colour: getComputedStyle(answer).backgroundColor, tail: tail(answer, '::before') },
					parts: parts.length,
					ordered: parts.every((p, i) => i === 0 || p.top >= parts[i - 1].bottom - 1),
					inside: parts.every((p) => p.top >= box.top && p.bottom <= box.bottom && p.left >= box.left && p.right <= box.right),
					beyond: [...answer.querySelectorAll('*')].filter((el) => {
						if (el.getBoundingClientRect().right <= box.right + 0.5) return false;
						for (let p = el.parentElement; p && p !== answer; p = p.parentElement) {
							if (['auto', 'scroll', 'hidden'].includes(getComputedStyle(p).overflowX) && p.getBoundingClientRect().right <= box.right + 0.5) return false;
						}
						return true;
					}).map((el) => `${el.tagName}.${el.className}`).slice(0, 5),
					cut: [...answer.querySelectorAll('table')].filter((el) => el.scrollWidth > el.clientWidth + 1 || [...el.querySelectorAll('th, td')].some((c) => c.getBoundingClientRect().right > el.getBoundingClientRect().right + 1)).length,
					unreachable: [...answer.querySelectorAll('pre')].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'auto').length,
					strip: box.right - (at('tl-chat-picture', answer)?.right ?? box.right),
					edge: list.getBoundingClientRect().right,
					sideways: list.scrollWidth - list.clientWidth
				};
			});
			const where = `${device}, ${look}`;
			expect(seen.me.width, `${where}: the person's bubble is at most 560 px wide`).toBeLessThanOrEqual(560);
			expect(seen.answer.width, `${where}: the answer's bubble is at most ${wide ? 760 : 660} px wide`).toBeLessThanOrEqual(wide ? 760 : 660);
			expect(seen.me.right + 8, `${where}: the tail on the right is on the screen`).toBeLessThanOrEqual(seen.edge);
			expect(seen.me.colour, `${where}: the person's bubble`).toBe(look === 'dark' ? 'rgb(43, 58, 107)' : 'rgb(217, 226, 252)');
			expect(seen.answer.colour, `${where}: the answer's bubble`).toBe(look === 'dark' ? 'rgb(31, 35, 44)' : 'rgb(255, 255, 255)');
			expect(seen.me.tail, `${where}: tail at the bottom right`).toMatchObject({ colour: seen.me.colour, right: '-8px', bottom: '0px' });
			expect(seen.answer.tail, `${where}: tail at the bottom left`).toMatchObject({ colour: seen.answer.colour, left: '-8px', bottom: '0px' });
			expect(seen.parts, `${where}: picture, words and actions are there`).toBeGreaterThanOrEqual(3);
			expect(seen.ordered, `${where}: picture, steps, words, actions from top to bottom`).toBe(true);
			expect(seen.inside, `${where}: all of the answer is inside its bubble`).toBe(true);
			expect(seen.beyond, `${where}: nothing reaches past the right edge of the bubble`).toEqual([]);
			expect(seen.unreachable, `${where}: code wider than the bubble scrolls sideways`).toBe(0);
			expect(seen.cut, `${where}: every column of a table is in view without scrolling sideways`).toBe(0);
			expect(seen.strip, `${where}: the picture fills the bubble`).toBeLessThanOrEqual(15);
			expect(seen.sideways, `${where}: nothing is cut off at the side`).toBeLessThanOrEqual(0);
		}
	}
	await page.emulateMedia({ colorScheme: 'light' });
	await page.setViewportSize(SIZES[0][1]);
}

/** The app's own notes of a chat that this device has. */
const notesOf = (page: Page, chatId: string): Promise<number> =>
	page.evaluate(async (id: string) => {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const open = indexedDB.open('chats_db');
			open.onsuccess = () => resolve(open.result);
			open.onerror = () => reject(open.error);
		});
		try {
			const store = db.objectStoreNames.contains('saved_messages_v34') ? 'saved_messages_v34' : 'messages';
			const rows = await new Promise<{ chat_id?: string; role?: string }[]>((resolve, reject) => {
				const all = db.transaction(store).objectStore(store).getAll();
				all.onsuccess = () => resolve(all.result);
				all.onerror = () => reject(all.error);
			});
			return rows.filter((row) => row.chat_id === id && row.role === 'system').length;
		} finally {
			db.close();
		}
	}, chatId);

const scrollTo = (page: Page, end: boolean): Promise<void> =>
	page.getByTestId('tl-chat-thread').evaluate((el: Element, down: boolean) => el.scrollTo(0, down ? el.scrollHeight : 0), end);

// contract-test: tooling
test('timeline: an opened chat reads like a normal chat', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(SIZES[0][1]);
	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	await storeFinishedChats(helper, [...CHATS, GARDEN]);
	await helper.close();
	await page.goto('/dev/timeline?day=day');
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 60_000 });

	const [neck, plan, long, skill] = CHATS;
	let pictureFirst = false;
	const open = async (chat: FinishedChat): Promise<void> => {
		await page.setViewportSize(SIZES[0][1]);
		await page.locator(`[data-testid="tl-card"][data-card-id="${chat.id}"]`).first().click({ timeout: 60_000 });
		await expect(page.getByTestId('tl-card-title')).toHaveText(chat.title);
		// A card with a picture opens the picture first; its chat is one tap further.
		pictureFirst = (await page.getByTestId('tl-card-screen').getAttribute('data-mode')) !== 'chat';
		if (pictureFirst) await page.getByTestId('tl-open-chat').click();
		await expect(page.getByTestId('tl-msg-user')).toHaveText(chat.question);
		await expect(page.getByTestId('tl-pens')).toHaveCount(0);
		await expect(page.getByTestId('tl-open-chat')).toHaveCount(0);
	};
	const close = async (): Promise<void> => {
		await page.getByTestId('tl-back').click();
		if (pictureFirst) {
			await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-mode', 'result');
			await page.getByTestId('tl-back').click();
		}
		await expect(page.getByTestId('tl-card-screen')).toBeHidden();
	};
	const answer = page.getByTestId('tl-msg-assistant');

	await test.step('a note on advice makes no heading, and a note of the app in the chat is no empty bubble', async () => {
		await open(neck);
		await expect(answer).toContainText(LAST);
		await expect.poll(() => notesOf(page, neck.id), { timeout: 60_000, message: 'the note is on this device' }).toBe(1);
		await expect(answer.locator('h1, h2, h3'), 'the last sentence is an ordinary one').toHaveCount(0);
		await expect(answer.locator('hr')).toHaveCount(1);
		await expect(page.getByTestId('tl-answer-bubble'), 'one answer, one bubble').toHaveCount(1);
		await expect(page.getByTestId('tl-msg-model'), 'an answer that names no model gets no guess').toHaveCount(0);
		await scrollTo(page, true);
		await looks(page, testInfo, 'note-on-advice');
		await page.setViewportSize(SIZES[0][1]);
		await close();
	});

	await test.step('a long chat opens at the beginning of its newest answer and then stands still', async () => {
		for (const [device, size] of SIZES) {
			await page.setViewportSize(size);
			await page.locator(`[data-testid="tl-card"][data-card-id="${GARDEN.id}"]`).first().click({ timeout: 60_000 });
			await expect(page.getByTestId('tl-msg-assistant').last()).toContainText(BEGINNING);
			await expect(page.getByTestId('tl-msg-assistant').last()).toBeInViewport();
			const places = await page.getByTestId('tl-chat-thread').evaluate(async (list: Element) => {
				const seen: number[] = [];
				for (const until = performance.now() + 4_000; performance.now() < until; ) {
					const answer = [...list.querySelectorAll('[data-testid="tl-answer-bubble"]')].at(-1);
					if (answer) seen.push(answer.getBoundingClientRect().top - list.getBoundingClientRect().top);
					await new Promise((next) => requestAnimationFrame(next));
				}
				return { first: seen[0], last: seen.at(-1) ?? NaN, moved: Math.max(...seen) - Math.min(...seen) };
			});
			await testInfo.attach(`opens-at-the-answer-${device}.png`, { body: await page.screenshot(), contentType: 'image/png' });
			expect(places.last, `${device}: the newest answer begins near the top`).toBeGreaterThanOrEqual(0);
			expect(places.last, `${device}: the newest answer begins near the top`).toBeLessThanOrEqual(220);
			expect(places.moved, `${device}: nothing moves by itself`).toBeLessThanOrEqual(1);
			await close();
		}
	});

	await test.step('a long answer with a list and a table', async () => {
		await open(long);
		await expect(answer.locator('table')).toBeVisible();
		await expect(answer.locator('li')).toHaveCount(4);
		await expect(page.getByTestId('tl-msg-model'), 'the model that answered stands under its answer').toHaveText('Claude Sonnet 5.6');
		await expectBubbles(page, true);
		for (const end of [false, true]) {
			for (const [, size] of SIZES) {
				await page.setViewportSize(size);
				await scrollTo(page, end);
			}
			await page.setViewportSize(SIZES[0][1]);
			await scrollTo(page, end);
			await looks(page, testInfo, end ? 'long-answer-end' : 'long-answer');
		}
		await page.setViewportSize(SIZES[0][1]);
		const wide = await page.getByTestId('tl-chat-thread').evaluate((el: Element) => el.scrollWidth - el.clientWidth);
		expect(wide, 'nothing is cut off at the side of a phone').toBeLessThanOrEqual(0);
		await close();
	});

	await test.step('a table with many columns fits the phone too', async () => {
		await open(plan);
		await expect(answer.locator('th')).toHaveCount(6);
		await expectBubbles(page, true);
		await scrollTo(page, true);
		await looks(page, testInfo, 'wide-table');
		await page.setViewportSize(SIZES[0][1]);
		await close();
	});

	await test.step('an answer made with a skill names what was used', async () => {
		await open(skill);
		await expect(answer).toContainText('The 10:02 is faster');
		await expect(page.getByTestId('tl-msg-steps'), 'the line names the app').toHaveText(/^\s*Used the Travel app\s*$/i, { timeout: 30_000 });
		await expect(page.getByTestId('tl-chat').getByTestId('embed-preview'), 'no card of the skill').toHaveCount(0);
		await expect(answer.locator('li'), 'no empty list points').toHaveCount(0);
		// The app draws the blank line between two paragraphs as an empty one: exactly one, however much was taken out.
		await expect(answer.locator('p'), 'two paragraphs with one blank line between them').toHaveText([/Three trains leave/, /^\s*$/, /The 10:02 is faster/]);
		await expectBubbles(page, false);
		await looks(page, testInfo, 'skill-in-words');
	});

	await test.step('its line unfolds the steps and what they found', async () => {
		await page.setViewportSize(SIZES[0][1]);
		await settled(page);
		const line = page.getByTestId('tl-steps-line');
		await expect(line).toHaveAttribute('aria-expanded', 'false');
		await expect(page.getByTestId('tl-step')).toHaveCount(0);
		const top = async (): Promise<number> => (await line.boundingBox())?.y ?? -1;
		const before = await top();
		await line.click();
		await expect(page.getByTestId('tl-step')).toHaveCount(1);
		await expect(page.getByTestId('tl-step')).toContainText('Found 3 connections');
		await expect(page.getByTestId('tl-step-found')).toContainText('09:14 – 12:02');
		await expect(page.getByTestId('tl-step-found')).toContainText('2h 48m, 1 change');
		await expect(page.getByTestId('tl-step-more')).toHaveText('+2');
		// The price stands at the end of the detail line: it has to be in sight on the phone as well.
		const detail = page.getByTestId('tl-step-found').getByText('2h 48m, 1 change');
		await expect(detail).toContainText('39');
		const cut = await detail.evaluate((el: Element) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
		expect(Math.max(...cut), 'the detail line with its price is whole').toBeLessThanOrEqual(1);
		expect(Math.abs((await top()) - before), 'the line stays where it was tapped').toBeLessThanOrEqual(1);
		await looks(page, testInfo, 'steps-open');
		await page.setViewportSize(SIZES[0][1]);
		await page.getByTestId('tl-step-more').click();
		await expect(page.getByTestId('tl-embed-full'), 'all results open').toBeVisible({ timeout: 30_000 });
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('tl-embed-full')).toHaveCount(0);
		await line.click();
		await expect(page.getByTestId('tl-step')).toHaveCount(0);
	});
});
