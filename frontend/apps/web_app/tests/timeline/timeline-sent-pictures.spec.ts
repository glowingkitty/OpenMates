/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=stored chats only, no sound is played or recorded
/**
 * A picture the person sent is only the picture with round corners, never the preview of a file with
 * its app symbol and buttons, and a tap opens it large; a see-through picture with dark lines stands on
 * a light ground in light and dark (owner, 26 Dec). At phone size, for every way an older message
 * carries it: a stored picture, a drawing (SVG) as code in the message, a code file that holds one. The
 * uploaded photo opens whole and in its full size, with what the check of its origin said; a picture
 * that does not come says so and can be asked for again. The same ground under a see-through picture an answer made, on its card and large.
 */
export {};
import type { Locator, Page, Route, TestInfo } from '@playwright/test';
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
const GROUND = 'rgb(244, 241, 234)';
/** Dark lines and nothing behind them. */
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 240" width="720" height="480"><g fill="none" stroke="#14161a" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"><path d="M60 190V90l120-60 120 60v100Z"/><path d="M150 190v-60h60v60M90 110h36M234 110h36"/></g></svg>`;
const FENCE = '`'.repeat(3);
const named = (type: string, id: string): string => `${FENCE}json\n${JSON.stringify({ type, embed_id: id })}\n${FENCE}`;

const attach = async (page: Page, testInfo: TestInfo, name: string): Promise<void> => {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
};
const ground = (el: Locator): Promise<string> => el.evaluate((node: Element) => getComputedStyle(node).backgroundColor);

// contract-test: tooling
test('a sent picture is only the picture, on a light ground when it is see-through', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 720, height: 480 });
	await page.setContent(`<body style="margin:0;background:transparent">${SVG}</body>`);
	const file = storedPicture(await page.screenshot({ omitBackground: true }), { width: 720, height: 480 });
	const photo = async (width: number, height: number, like?: ReturnType<typeof storedPicture>): Promise<ReturnType<typeof storedPicture>> => {
		await page.setViewportSize({ width, height });
		await page.setContent('<body style="margin:0;height:100vh;background:linear-gradient(#f7b267 0 20%,#7fb7be 20% 55%,#2d6a4f 55% 90%,#9d4edd 90%)"></body>');
		return storedPicture(await page.screenshot(), { width, height }, like);
	};
	const small = await photo(400, 600);
	const big = await photo(1200, 1800, small);
	await serveFiles(page, [file, small, big]);

	const image = (skill: string): StoredEmbed => ({
		id: randomUUID(), type: 'image', appId: 'images', skillId: skill,
		content: { type: 'image', app_id: 'images', skill_id: skill, status: 'finished', filename: 'house.svg', ...file.fields }
	});
	const uploaded = image('upload');
	const generated = image('upload');
	const portrait: StoredEmbed = {
		id: randomUUID(), type: 'images-image', appId: 'images', skillId: 'upload',
		content: {
			type: 'image', app_id: 'images', skill_id: 'upload', status: 'finished', filename: 'garden.jpg', ...small.fields,
			files: { preview: (small.fields.files as Record<string, object>).preview, full: { ...(big.fields.files as Record<string, object>).full, aes_nonce: big.fields.aes_nonce } },
			ai_detection: { ai_generated: 0.02, provider: 'sightengine', status: 'success' }
		}
	};
	const code: StoredEmbed = {
		id: randomUUID(), type: 'code', appId: 'code', skillId: 'code',
		content: { type: 'code', app_id: 'code', skill_id: 'code', status: 'finished', language: 'svg', filename: 'house.svg', code: SVG, line_count: 1 }
	};
	const at = Math.floor(Date.now() / 1000) - 600;
	const chat = (title: string, question: string, answer: string, embeds: StoredEmbed[], i: number): FinishedChat => ({
		id: randomUUID(), title, question, answer, embeds, icon: 'image', category: 'design', at: at + i * 10
	});
	const sent = [
		{ name: 'stored-picture', chat: chat('House as a stored picture', `${named('image', uploaded.id)}\n\nTurn this house into a file for embroidery`, 'I start with the outline.', [uploaded], 0) },
		{ name: 'drawing-as-code', chat: chat('House as a drawing', `Turn this house into a file for embroidery\n\n${FENCE}svg:house.svg\n${SVG}\n${FENCE}`, 'I start with the roof.', [], 1) },
		{ name: 'code-file', chat: chat('House as a code file', `${named('code', code.id)}\n\nTurn this house into a file for embroidery`, 'I start with the door.', [code], 2) }
	];
	const made = chat('House as a drawing of the answer', 'Draw a house with a few lines', `${named('image', generated.id)}\n\nHere is the house.`, [generated], 3);
	const garden = chat('Garden in summer', `${named('images-image', portrait.id)}\n\nWhat grows here?`, 'I see lavender.', [portrait], 4);
	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	await helper.goto('/dev/timeline?day=day');
	await expect(helper.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(helper, [...sent.map((s) => s.chat), made, garden]);
	await helper.close();

	await page.setViewportSize(PHONE);
	const screen = page.getByTestId('tl-card-screen');
	const large = page.getByTestId('tl-result-holder').locator('img');
	for (const theme of ['light', 'dark'] as const) {
		for (const { name, chat: { id } } of sent) {
			await test.step(`${name}, ${theme}`, async () => {
				await page.goto(`/dev/timeline?day=day&theme=${theme}&card=${id}&mode=chat`);
				await expect(screen).toHaveAttribute('data-mode', 'chat', { timeout: 90_000 });
				const bubble = page.getByTestId('tl-msg-user');
				const picture = bubble.getByTestId('tl-msg-picture');
				await expect(picture.locator('img')).toBeVisible({ timeout: 60_000 });
				await expect(picture).toHaveCount(1);
				await expect(bubble.getByTestId('embed-preview'), 'nothing of the old preview').toHaveCount(0);
				await expect(picture.locator('button, svg'), 'nothing on the picture').toHaveCount(0);
				await expect(bubble).toContainText('Turn this house into a file for embroidery');
				await expect(bubble).not.toContainText('<svg');
				expect(await ground(picture.locator('img'))).toBe(GROUND);
				// The chat opens at the answer.
				await picture.evaluate((el: Element) => el.scrollIntoView({ block: 'center' }));
				await attach(page, testInfo, `${name}-message-${theme}`);
				await picture.click();
				await expect(screen).toHaveAttribute('data-mode', 'result');
				await expect(large).toBeVisible();
				expect(await ground(large)).toBe(GROUND);
				await attach(page, testInfo, `${name}-large-${theme}`);
				await page.getByTestId('tl-back').click();
				await expect(screen).toHaveAttribute('data-mode', 'chat');
			});
		}
		await test.step(`an uploaded photo, ${theme}`, async () => {
			const place = page.getByTestId('tl-msg-user').getByTestId('tl-msg-picture');
			const chatOf = `/dev/timeline?day=day&theme=${theme}&card=${garden.id}&mode=chat`;
			const broken = /\/test-stored-file-1$/;
			await page.route(broken, (route: Route) => route.abort());
			await page.goto(chatOf);
			await expect(place.getByTestId('tl-msg-picture-failed')).toBeVisible({ timeout: 60_000 });
			await place.evaluate((el: Element) => el.scrollIntoView({ block: 'center' }));
			await attach(page, testInfo, `photo-failed-${theme}`);
			await page.unroute(broken);
			await place.click();
			await expect(place.locator('img')).toBeVisible({ timeout: 30_000 });
			await expect(page.getByTestId('tl-msg-user').getByTestId('embed-preview')).toHaveCount(0);
			await place.click();
			await expect(large).toBeVisible();
			await expect.poll(() => large.evaluate((el: HTMLImageElement) => el.naturalWidth), { message: 'its full size' }).toBe(1200);
			await settled(page);
			const box = await large.boundingBox();
			expect(box!.height / box!.width, 'the whole photo in its own shape').toBeCloseTo(1.5, 1);
			await expect(page.getByTestId('tl-result-holder').getByTestId('image-authenticity-badge')).toHaveAttribute('data-authenticity-status', 'authentic');
			await attach(page, testInfo, `photo-large-${theme}`);
		});
		await test.step(`made by the answer, ${theme}`, async () => {
			await page.goto(`/dev/timeline?day=day&theme=${theme}`);
			await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
			const card = page.locator(`[data-testid="tl-card"][data-card-id="${made.id}"]`).first();
			await card.scrollIntoViewIfNeeded();
			const shot = card.getByTestId('tl-card-shot');
			await expect(shot).toBeVisible({ timeout: 60_000 });
			expect(await ground(shot)).toBe(GROUND);
			await expect(page.getByText('<svg'), 'no code in a bubble of a card').toHaveCount(0);
			await attach(page, testInfo, `made-card-${theme}`);
			const hero = card.getByTestId('tl-hero-open');
			await ((await hero.count()) ? hero : card).click();
			await expect(screen).toHaveAttribute('data-mode', 'result');
			await expect(large).toBeVisible({ timeout: 30_000 });
			expect(await ground(large)).toBe(GROUND);
			await attach(page, testInfo, `made-large-${theme}`);
		});
	}
});
