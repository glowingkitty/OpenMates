/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=stored chats only, no sound is played or recorded
/**
 * A tap on a card fills the screen with its picture, whatever that is made of, and only the speech
 * bubble there opens the chat (owner, 26 Dec). At phone size, light and dark, for chats that came to
 * this device without a stored picture: a stitch pattern, code and a document. A tap on the large
 * picture opens the result with all it has. A chat of words has no picture and opens at once.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';
import type { FinishedChat, StoredEmbed } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');
const { serveFiles, storedPicture } = require('./helpers/stored-file');

const { email, password, otpKey } = getTestAccount();
const PHONE = { width: 390, height: 844 };
/** A stitched fox, see-through around it like the finished pattern. */
const FOX = `<body style="margin:0;background:transparent"><svg viewBox="0 0 360 296" width="720" height="592" style="display:block"><path d="M20 4 110 70h140L340 4l-20 170-140 118L40 174Z" fill="#d9702b"/><path d="M180 292 60 180l70-10 50 60 50-60 70 10Z" fill="#fff8ee"/><circle cx="120" cy="140" r="12"/><circle cx="240" cy="140" r="12"/><circle cx="180" cy="262" r="16"/></svg></body>`;
const CODE = `def hours_of_light(day):\n    """Rough length of a day in Berlin."""\n    return 12.3 + 4.4 * sin(2 * pi * (day - 80) / 365)\n\nfor day in range(1, 366, 30):\n    print(day, round(hours_of_light(day), 1))\n`;

interface Case {
	name: string;
	type: string;
	app: string;
	skill: string;
	question: string;
	words: string;
	picture: string;
	content: Record<string, unknown>;
}

const attach = async (page: Page, testInfo: TestInfo, name: string): Promise<void> => {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
};

// contract-test: tooling
test('a tap on a card opens its picture large, and only the speech bubble opens the chat', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 720, height: 592 });
	await page.setContent(FOX);
	const fox = storedPicture(await page.screenshot({ omitBackground: true }), { width: 720, height: 592 });
	await serveFiles(page, [fox]);

	const cases: Case[] = [
		{
			name: 'stitch-pattern', type: 'embroidery_design', app: 'design', skill: 'embroidery', question: 'Turn my fox into a file for the embroidery machine', words: 'The fox is ready to sew.', picture: 'chart',
			content: { title: 'Fox', width_mm: 90, height_mm: 74, stitch_count: 12840, thread_changes: 3, estimated_minutes: 29, hoop: '130x180', fits_hoop: 'yes', fabric: 'normal', ...fox.fields }
		},
		{
			name: 'code', type: 'code', app: 'code', skill: 'code', question: 'Write a script for the length of the days', words: 'It prints one line a month.', picture: 'drawn',
			content: { language: 'python', filename: 'daylight.py', code: CODE, line_count: 6 }
		},
		{
			name: 'document', type: 'document', app: 'docs', skill: 'document', question: 'Write the invitation for the summer party', words: 'The invitation is written.', picture: 'drawn',
			content: {
				title: 'Summer party', filename: 'party.docx', html: '<h1>Summer party</h1><p>Dear neighbours, on Saturday we lay the long table in the yard.</p>', word_count: 12,
				docx_model: { blocks: [{ type: 'heading', level: 1, text: 'Summer party' }, { type: 'paragraph', runs: [{ text: 'Dear neighbours, on Saturday we lay the long table in the yard. Bring a chair and something to share.' }] }] }
			}
		}
	];
	const at = Math.floor(Date.now() / 1000) - 600;
	const chats = cases.map((made, i): { made: Case; chat: FinishedChat } => {
		const embed: StoredEmbed = { id: randomUUID(), type: made.type, appId: made.app, skillId: made.skill, content: { type: made.type, app_id: made.app, skill_id: made.skill, status: 'finished', ...made.content } };
		const fence = '`'.repeat(3);
		return {
			made,
			chat: {
				id: randomUUID(), title: `Opens ${made.name}`, question: made.question, icon: 'file-text', category: 'general_knowledge', embeds: [embed],
				answer: `${fence}json\n${JSON.stringify({ type: made.type, embed_id: embed.id })}\n${fence}\n\n${made.words}`, at: at + i * 10
			}
		};
	});
	/** An answer with two results: one is its picture, the other stands among its words. */
	const twice = ((): FinishedChat => {
		const embeds = [cases[0], cases[1]].map((made): StoredEmbed => ({ id: randomUUID(), type: made.type, appId: made.app, skillId: made.skill, content: { type: made.type, app_id: made.app, skill_id: made.skill, status: 'finished', ...made.content } }));
		const fence = '`'.repeat(3);
		const named = embeds.map(({ id, type }) => `${fence}json\n${JSON.stringify({ type, embed_id: id })}\n${fence}`);
		return {
			id: randomUUID(), title: 'Two results', question: 'Make the file and a script beside it', icon: 'file-text', category: 'general_knowledge', embeds,
			answer: `${named[0]}\n\nThe fox is ready.\n\n${named[1]}\n\nThe script is below.`, at: at + 90
		};
	})();
	const words: FinishedChat = {
		id: randomUUID(), title: 'Why the sky is blue', question: 'Why is the sky blue?', icon: 'cloud', category: 'science', embeds: [],
		answer: 'Air scatters the short waves of light more than the long ones. That is why blue reaches us from every side.', at: at + 100
	};
	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	await helper.goto('/dev/timeline?day=day');
	await expect(helper.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(helper, [...chats.map(({ chat }) => chat), twice, words]);
	await helper.close();

	await page.setViewportSize(PHONE);
	const screen = page.getByTestId('tl-card-screen');
	const cardOf = (id: string) => page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first();
	/** The large card of Now has its picture as a button of its own. */
	const press = async (id: string): Promise<void> => {
		const hero = cardOf(id).getByTestId('tl-hero-open');
		await ((await hero.count()) ? hero : cardOf(id)).click();
	};
	for (const theme of ['light', 'dark'] as const) {
		await page.goto(`/dev/timeline?day=day&theme=${theme}`);
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		for (const { made, chat } of chats) {
			await test.step(`${made.name}, ${theme}`, async () => {
				const picture = cardOf(chat.id).getByTestId('tl-card-pic').first();
				await cardOf(chat.id).scrollIntoViewIfNeeded();
				await expect(picture).toHaveAttribute('data-picture', made.picture, { timeout: 60_000 });
				await attach(page, testInfo, `${made.name}-card-${theme}`);

				await press(chat.id);
				await expect(screen).toHaveAttribute('data-mode', 'result');
				const large = page.getByTestId('tl-result-holder');
				await expect(large.getByTestId('tl-card-pic')).toHaveAttribute('data-picture', made.picture);
				const open = page.getByTestId('tl-result-open');
				await expect(open, 'the result itself is one more tap away').toBeVisible({ timeout: 30_000 });
				if (made.picture !== 'drawn') {
					// At the second visit the card shows a small kept copy; opened it is as sharp as at the first.
					const pixels = (): Promise<number> =>
						large.getByTestId('tl-card-shot').last().evaluate(async (el: HTMLElement) => {
							const image = new Image();
							image.src = /url\("(.+)"\)/.exec(getComputedStyle(el).backgroundImage)![1];
							await image.decode();
							return image.naturalWidth;
						});
					await expect.poll(pixels, { timeout: 30_000, message: 'the picture itself, not the small copy' }).toBeGreaterThan(700);
				}
				await expect(large.getByTestId('embed-preview'), 'never the small preview of the current app').toHaveCount(0);
				expect((await large.boundingBox())?.width, 'from side to side').toBeGreaterThan(PHONE.width - 30);
				await attach(page, testInfo, `${made.name}-large-${theme}`);

				await open.click();
				await expect(page.getByTestId('tl-embed-full')).toBeVisible({ timeout: 30_000 });
				await attach(page, testInfo, `${made.name}-full-${theme}`);
				await page.getByTestId('tl-full-back').click();
				await expect(page.getByTestId('tl-embed-full')).toHaveCount(0);
				await expect(screen).toHaveAttribute('data-mode', 'result');

				await page.getByTestId('tl-open-chat').click();
				await expect(screen).toHaveAttribute('data-mode', 'chat');
				await expect(page.getByTestId('tl-msg-assistant')).toContainText(made.words, { timeout: 30_000 });
				await page.getByTestId('tl-chat-picture').click();
				await expect(page.getByTestId('tl-embed-full'), 'a tap in the chat opens it as well').toBeVisible({ timeout: 30_000 });
				await page.getByTestId('tl-full-back').click();
				await page.getByTestId('tl-back').click();
				await expect(screen).toHaveAttribute('data-mode', 'result');
				await page.getByTestId('tl-back').click();
				await expect(screen).toHaveCount(0);
			});
		}
		await test.step(`a result among the words of an answer, ${theme}`, async () => {
			await page.goto(`/dev/timeline?day=day&theme=${theme}&card=${twice.id}&mode=chat`);
			const among = page.getByTestId('tl-msg-assistant').getByTestId('embed-preview').first();
			await expect(among).toBeVisible({ timeout: 90_000 });
			await among.scrollIntoViewIfNeeded();
			await attach(page, testInfo, `among-words-${theme}`);
			await among.click();
			await expect(page.getByTestId('tl-embed-full')).toBeVisible({ timeout: 30_000 });
			await attach(page, testInfo, `among-words-full-${theme}`);
			await page.goto(`/dev/timeline?day=day&theme=${theme}`);
			await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		});
		await test.step(`words alone, ${theme}`, async () => {
			await cardOf(words.id).scrollIntoViewIfNeeded();
			await expect(cardOf(words.id).getByTestId('tl-card-pic').first()).toHaveAttribute('data-drawn', 'answer', { timeout: 60_000 });
			await press(words.id);
			await expect(screen).toHaveAttribute('data-mode', 'chat');
			await page.getByTestId('tl-back').click();
			await expect(screen).toHaveCount(0);
		});
	}
});
