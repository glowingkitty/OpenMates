/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * What a card shows without a picture of its own: an open question as the person's message, with its
 * tip at the lower right, and the beginning of a plain answer as a message of OpenMates, with its tip
 * at the lower left and another colour. A list and a table show their points. The title of a chat is
 * never in its picture, and long words end after a whole one. The answer about rice is there as
 * typed and as spoken in a call (a stored call answer; no call is made here). Screens of a phone,
 * an iPad and a laptop, light and dark, are attached.
 */
export {};
import type { Locator, Page, TestInfo } from '@playwright/test';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

test.describe.configure({ retries: 0 });

const { email, password, otpKey } = getTestAccount();
const DEVICES = [
	['iphone', { width: 390, height: 844 }],
	['ipad', { width: 820, height: 1180 }],
	['laptop', { width: 1280, height: 800 }]
] as const;

const LONG =
	'Sourdough bread keeps best in a paper bag inside a wooden box, because the crust stays dry while the crumb keeps its moisture for three or four days, even in a warm kitchen in the middle of summer when other bread turns stale or mouldy much sooner than you would like.';

interface Shown {
	from?: 'me' | 'openmates';
	layout?: string;
	says: string;
}
/** Oldest last, so that the two bubbles stand first. */
const CHATS: { title: string; question: string; answer: string; shown: Shown }[] = [
	{ title: 'Water for rice', question: 'How much water do I need for one cup of white rice?', answer: 'Use two cups of water for one cup of white rice. Let it rest for ten minutes after cooking.', shown: { from: 'openmates', says: 'Use two cups of water' } },
	{ title: 'Train to the coast', question: 'Which train takes me to the coast on Saturday morning?', answer: '', shown: { from: 'me', says: 'Which train takes me to the coast' } },
	{ title: 'Rice in a call', question: 'How much water for a cup of rice?', answer: 'You want to know how much water you need for one cup of rice. Use two cups of water for one cup of white rice.', shown: { from: 'openmates', says: 'Use two cups of water' } },
	{ title: 'Keeping bread fresh', question: 'How do I keep sourdough bread fresh?', answer: LONG, shown: { from: 'openmates', says: 'Sourdough bread keeps best' } },
	{ title: 'Herbs for the balcony', question: 'Which three herbs grow well on a sunny balcony?', answer: 'These grow well:\n\n- Rosemary\n- Thyme\n- Sage', shown: { from: 'openmates', says: 'These grow well: Rosemary, Thyme, Sage' } },
	{ title: 'Worktops compared', question: 'Oak or stone for the kitchen?', answer: '| Property | Oak | Stone |\n|---|---|---|\n| Price | 180 € | 320 € |\n| Care | Oil twice a year | Seal once |', shown: { layout: 'table', says: '180 €' } },
	{ title: 'Kinds of rice', question: 'Compare the water for three kinds of rice', answer: `| Type of rice | Water per 1 cup of uncooked rice | Notes |\n|---|---|---|\n${['White rice', 'Brown rice', 'Basmati'].map((kind) => `| ${kind} | 2 cups | a little less water when the grains were rinsed or soaked before (e.g. for half an hour) |`).join('\n')}`, shown: { layout: 'table', says: 'Water per 1 cup of uncooked rice' } }
];

/** Where the bubble, its words and its tip are, read from the page itself. */
const bubbleLook = (stage: Element): { side: string; tip: string; colour: string; ground: string; inside: boolean; words: string; cut: boolean } => {
	const bubble = stage.querySelector('.bubble-me') as HTMLElement;
	const words = stage.querySelector('.clamp') as HTMLElement;
	const [area, box] = [stage.getBoundingClientRect(), bubble.getBoundingClientRect()];
	const tail = getComputedStyle(bubble, '::after');
	return {
		// The bubble stands at the side of its tip; the tip needs up to 26 px there.
		side: area.right - box.right <= 27 && box.left - area.left >= 9 && parseFloat(tail.right) < 0 ? 'right' : box.left - area.left <= 27 ? 'left' : 'middle',
		tip: tail.content === 'none' ? 'none' : parseFloat(tail.left) < 0 ? 'left' : parseFloat(tail.right) < 0 ? 'right' : 'inside',
		colour: getComputedStyle(bubble).backgroundColor,
		ground: getComputedStyle(stage).backgroundColor,
		inside: box.left >= area.left - 0.5 && box.right <= area.right + 0.5 && box.top >= area.top - 0.5 && box.bottom <= area.bottom + 0.5,
		words: words.textContent ?? '',
		cut: words.scrollHeight > words.clientHeight + 1
	};
};

// contract-test: tooling
test('timeline: a card without a picture shows the question or the answer as a message with its tip', async (
	{ page }: { page: Page },
	testInfo: TestInfo
) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	const now = Math.floor(Date.now() / 1000);
	const chats = CHATS.map((chat, i) => ({ ...chat, id: randomUUID() as string, at: now - 20 - i * 5 }));
	await storeFinishedChats(
		page,
		chats.map(({ id, title, question, answer, at }) => ({ id, title, question, answer, at, icon: 'search', category: 'general_knowledge', embeds: [] }))
	);

	const heights = new Map<string, Set<number>>();
	for (const [device, size] of DEVICES) {
		await page.setViewportSize(size);
		for (const theme of ['light', 'dark'] as const) {
			await page.goto(`/dev/timeline?day=day&theme=${theme}`);
			await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
			const colours = new Map<string, string>();
			const grounds = new Set<string>();
			for (const chat of chats) {
				const where = `${chat.title}, ${device}, ${theme}`;
				const card: Locator = page.locator(`[data-testid="tl-card"][data-card-id="${chat.id}"]`).first();
				await card.scrollIntoViewIfNeeded({ timeout: 30_000 });
				const pic = card.getByTestId('tl-card-pic').first();
				await expect(pic, where).toContainText(chat.shown.says, { timeout: 45_000 });
				await expect(pic, `the title is not in the picture: ${where}`).not.toContainText(chat.title);
				await settled(page);
				const box = await pic.boundingBox();
				const key = `${device}, ${await card.getAttribute('data-hero')}`;
				heights.set(key, (heights.get(key) ?? new Set<number>()).add(Math.round(box?.height ?? 0)));
				await testInfo.attach(`${device}-${theme}-${chat.title.toLowerCase().replaceAll(' ', '-')}.png`, { body: await card.screenshot(), contentType: 'image/png' });
				if (!chat.shown.from) {
					await expect(pic, where).toHaveAttribute('data-drawn', chat.shown.layout ?? '');
					await expect(pic, `no word of the table is cut: ${where}`).not.toContainText('…');
					continue;
				}
				const bubble = pic.getByTestId('tl-card-bubble');
				await expect(bubble, where).toHaveAttribute('data-from', chat.shown.from);
				const look = await bubble.evaluate(bubbleLook);
				const side = chat.shown.from === 'me' ? 'right' : 'left';
				expect({ side: look.side, tip: look.tip, inside: look.inside, cut: look.cut }, where).toEqual({ side, tip: side, inside: true, cut: false });
				// The items of a list stand one behind the other.
				const whole = chat.shown.from === 'me' ? chat.question : chat.answer.replace(/\n+- /, ' ').replace(/\n- /g, ', ');
				const words = look.words.replace(/…$/, '');
				const at = whole.indexOf(words);
				expect(at, `the words are the message's own: ${where}`).toBeGreaterThanOrEqual(0);
				expect(whole.charAt(at + words.length), `it ends after a whole word: ${where}`).not.toMatch(/\p{L}/u);
				colours.set(chat.shown.from, look.colour);
				grounds.add(look.ground);
				expect(look.colour, `the bubble stands out from its ground: ${where}`).not.toBe(look.ground);
			}
			expect(colours.get('me'), `the two sides have different colours: ${device}, ${theme}`).not.toBe(colours.get('openmates'));
			expect(grounds.size, `both sides have the same ground: ${device}, ${theme}`).toBe(1);
			await page.locator(`[data-testid="tl-card"][data-card-id="${chats[0].id}"]`).first().scrollIntoViewIfNeeded();
			await settled(page);
			await testInfo.attach(`screen-${device}-${theme}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		}
	}
	for (const [where, all] of heights) expect([...all], `every picture has the same height: ${where}`).toHaveLength(1);
});

// contract-test: tooling
test('timeline: the line that belongs to a number stands below it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto('/dev/timeline/pictures?template=number');
	for (const [set, value, line] of [['rice', '2 cups of water', 'for 1 cup of white rice'], ['normal', '1,460 km', 'walked this year']]) {
		const example = page.locator(`[data-example="number-${set}"]`);
		for (const size of ['card', 'large']) {
			const picture = example.locator(`[data-testid="tl-info"][data-size="${size}"]`);
			const [number, below] = await Promise.all([picture.getByText(value, { exact: true }).first().boundingBox(), picture.getByText(line, { exact: true }).boundingBox()]);
			expect(below?.y ?? 0, `${set}, ${size}`).toBeGreaterThanOrEqual((number?.y ?? Infinity) + (number?.height ?? 0) - 6);
		}
		await testInfo.attach(`number-${set}.png`, { body: await example.screenshot(), contentType: 'image/png' });
	}
});
