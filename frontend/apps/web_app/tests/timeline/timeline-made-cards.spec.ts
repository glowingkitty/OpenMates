/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=stored chats only, no sound is played or recorded
/**
 * What an answer made is its picture, on the card and above the answer: an app as its latest stored
 * screenshot, a stitch pattern as the whole pattern, a document as the document, an email as the email, a table as the table. An app without
 * a screenshot shows its name and never waits for something that is not on its way. One tap on the
 * picture opens the thing itself. Neither the timeline nor opening a chat starts a preview. Real
 * signed-in account, real stack, stored chats; the screenshot's encrypted file is handed out here.
 */
export {};
import type { Page, Route, TestInfo } from '@playwright/test';
import type { FinishedChat, StoredEmbed } from './helpers/store-finished-chats';

const { createCipheriv, randomBytes, randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { settled } = require('./helpers/settled');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();
const SIZES = [['phone', 390, 844], ['ipad', 820, 1180], ['laptop', 1280, 800]] as const;
const SHOT_KEY = `application-previews/${randomUUID()}.png`;
const STITCH_KEY = `design/${randomUUID()}-preview.png`;
/** Its ears and chin reach the edges, so anything cut off is seen. */
const FOX = `<body style="margin:0;background:#f4f1ea"><svg viewBox="0 0 360 296" width="720" height="592"><path d="M20 4 110 70h140L340 4l-20 170-140 118L40 174Z" fill="#d9702b"/><path d="M180 292 60 180l70-10 50 60 50-60 70 10Z" fill="#fff8ee"/><circle cx="120" cy="140" r="12"/><circle cx="240" cy="140" r="12"/><circle cx="180" cy="262" r="16"/></svg></body>`;
const PAGE = `<body style="margin:0;height:100vh;background:#1d1b3a;color:#fff;font:700 120px system-ui;display:grid;place-content:center;text-align:center">
24:36<div style="font-size:34px;color:#b9b4ff">Write the talk</div></body>`;

interface Made {
	name: string;
	type: string;
	app: string;
	/** Where it is another name than the type. */
	skill?: string;
	/** What the answer says; the second sentence is not on a card. */
	words: string;
	/** Words on the picture; undefined for a real one. */
	seen: string[] | undefined;
	/** Words above the answer, where they are others than on the card. */
	above?: string[];
	/** `data-picture` and `data-drawn` of the card. */
	picture: string;
	drawn?: string;
	content: Record<string, unknown>;
}
const appContent = (more: Record<string, unknown>): Record<string, unknown> => ({
	name: 'Focus timer', framework: 'svelte', runtime: 'node', file_refs: [], entrypoints: [{ kind: 'web', command: 'npm run dev', port: 5173 }], ...more
});

function kinds(shot: Record<string, unknown>, fox: Record<string, unknown>): Made[] {
	return [
		{ name: 'app', type: 'application', app: 'code', words: 'The timer is ready.', seen: undefined, picture: 'app', content: appContent({ latest_screenshot: shot }) },
		{
			name: 'stitch-pattern', type: 'embroidery_design', app: 'design', skill: 'embroidery', words: 'The fox is ready to sew.', seen: undefined, picture: 'chart',
			content: { title: 'Fox', width_mm: 90, height_mm: 74, stitch_count: 12840, thread_changes: 3, estimated_minutes: 29, hoop: '130x180', fits_hoop: 'yes', fabric: 'normal', ...fox }
		},
		{
			name: 'app-without-picture', type: 'application', app: 'code', words: 'It counts 25 minutes. Then it rings.', seen: ['It counts 25 minutes'],
			above: ['Focus timer', 'It counts 25 minutes'], picture: 'drawn', drawn: 'answer', content: appContent({})
		},
		{
			name: 'document', type: 'document', app: 'docs', words: 'The talk is written.', seen: ['Talk for the congress', 'Start', 'Good evening.'], picture: 'drawn', drawn: 'document',
			content: {
				title: 'Talk for the congress', filename: 'talk.docx', html: '<h1>Talk for the congress</h1><h2>Start</h2><p>Good evening.</p>', word_count: 30,
				docx_model: {
					blocks: [
						{ type: 'heading', level: 1, text: 'Talk for the congress' }, { type: 'heading', level: 2, text: 'Start' },
						{ type: 'paragraph', runs: [{ text: 'Good evening. Tonight I show you how many chats work for you at the same time, and how you keep the overview.' }] },
						{ type: 'heading', level: 2, text: 'End' }, { type: 'paragraph', runs: [{ text: 'Thank you for listening.' }] }
					]
				}
			}
		},
		{
			name: 'email', type: 'mail', app: 'mail', words: 'The email is ready.', seen: ['Jana Wolff', 'Dinner on Saturday?', 'Hi Jana, are you free'], picture: 'drawn', drawn: 'mail',
			content: { receiver: 'Jana Wolff', subject: 'Dinner on Saturday?', content: 'Hi Jana, are you free on Saturday evening? I would like to cook.\n\nShall we say seven at my place?' }
		},
		{
			name: 'table', type: 'sheet', app: 'sheets', words: 'The tent costs the most.', seen: ['Tent', '120 €'], picture: 'drawn', drawn: 'table',
			content: { title: 'Camping costs', code: '| Thing | Price |\n|---|---|\n| Tent | 120 € |\n| Lamp | 20 € |', row_count: 2, col_count: 2 }
		}
	];
}

/** A picture of a running page, encrypted like a stored one. */
async function screenshotOf(page: Page, html: string, [width, height]: [number, number], s3Key: string): Promise<{ file: Buffer; stored: Record<string, unknown> }> {
	await page.setViewportSize({ width, height });
	await page.setContent(html);
	const [key, nonce] = [randomBytes(32), randomBytes(12)];
	const cipher = createCipheriv('aes-256-gcm', key, nonce);
	const file = Buffer.concat([cipher.update(await page.screenshot()), cipher.final(), cipher.getAuthTag()]);
	const stored = {
		files: { preview: { s3_key: s3Key, format: 'png' } }, s3_base_url: 'https://files.example.org',
		aes_key: key.toString('base64'), aes_nonce: nonce.toString('base64'), captured_at: 1_790_000_000
	};
	return { file, stored };
}

const attach = async (page: Page, testInfo: TestInfo, name: string): Promise<void> => {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
};

// contract-test: tooling
test('what an answer made is the picture of its card and of the answer, and a tap opens it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const shot = await screenshotOf(page, PAGE, [1280, 800], SHOT_KEY);
	const fox = await screenshotOf(page, FOX, [720, 592], STITCH_KEY);
	const files = { 'test-app-picture': [SHOT_KEY, shot.file], 'test-stitch-picture': [STITCH_KEY, fox.file] } as const;
	await page.context().route('**/v1/embeds/presigned-url**', (route: Route) => {
		const asked = decodeURIComponent(route.request().url());
		const name = Object.entries(files).find(([, [key]]) => asked.includes(key))?.[0];
		return name ? route.fulfill({ json: { url: `${new URL(page.url()).origin}/${name}`, expires_in: 600 } }) : route.continue();
	});
	for (const [name, [, body]] of Object.entries(files)) await page.context().route(`**/${name}`, (route: Route) => route.fulfill({ body, contentType: 'application/octet-stream' }));
	let starts = 0;
	await page.context().route('**/v1/applications/*/preview/start', (route: Route) => {
		starts += 1;
		return route.fulfill({ status: 403, json: { detail: { code: 'e2b_consent_required' } } });
	});

	const made = kinds(shot.stored, fox.stored).map((kind, i) => {
		const embed: StoredEmbed = { id: randomUUID(), type: kind.type, appId: kind.app, skillId: kind.skill ?? kind.type, content: { type: kind.type, app_id: kind.app, skill_id: kind.skill ?? kind.type, status: 'finished', ...kind.content } };
		const fence = '`'.repeat(3);
		const chat: FinishedChat = {
			id: randomUUID(), title: `Made ${kind.name}`, question: `Please make this: ${kind.name}`, icon: 'file-text', category: 'general_knowledge', embeds: [embed],
			answer: `${fence}json\n${JSON.stringify({ type: kind.type, embed_id: embed.id })}\n${fence}\n\n${kind.words}`, at: Math.floor(Date.now() / 1000) - 600 + i * 10
		};
		return { kind, chat };
	});
	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	await helper.goto('/dev/timeline?day=day');
	await expect(helper.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(helper, made.map(({ chat }) => chat));
	await helper.close();

	for (const [device, width, height] of SIZES) {
		await page.setViewportSize({ width, height });
		await page.goto('/dev/timeline?day=day');
		await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
		for (const { kind, chat } of made) {
			await test.step(`${kind.name}, ${device}: on its card`, async () => {
				const card = page.locator(`[data-testid="tl-card"][data-card-id="${chat.id}"]`).first();
				const picture = card.getByTestId('tl-card-pic').first();
				await card.scrollIntoViewIfNeeded();
				await expect(picture).toHaveAttribute('data-picture', kind.picture, { timeout: 60_000 });
				if (kind.drawn) await expect(picture).toHaveAttribute('data-drawn', kind.drawn);
				for (const words of kind.seen ?? []) await expect(picture).toContainText(words);
				await attach(page, testInfo, `card-${kind.name}-${device}`);
			});
		}
		for (const { kind, chat } of made) {
			await test.step(`${kind.name}, ${device}: above its answer, and opened by one tap`, async () => {
				await page.goto(`/dev/timeline?day=day&card=${chat.id}&mode=chat`);
				await expect(page.getByTestId('tl-msg-assistant')).toContainText(kind.words, { timeout: 90_000 });
				const above = page.getByTestId('tl-chat-picture');
				await expect(above).toHaveAttribute('data-made', kind.seen ? 'drawn' : kind.picture, { timeout: 60_000 });
				for (const words of kind.above ?? kind.seen ?? []) await expect(above).toContainText(words);
				await expect(page.getByTestId('tl-app-comes'), 'nothing is on its way').toHaveCount(0);
				await expect(page.getByTestId('tl-chat-thread').getByTestId('embed-preview'), 'it stands there once').toHaveCount(0);
				await attach(page, testInfo, `answer-${kind.name}-${device}`);
				await above.click();
				const open = page.getByTestId('tl-embed-full');
				await expect(open).toBeVisible({ timeout: 30_000 });
				if (kind.app === 'code') await expect(open.getByTestId('application-start-preview')).toBeEnabled({ timeout: 30_000 });
				await attach(page, testInfo, `open-${kind.name}-${device}`);
			});
		}
	}
	expect(starts, 'no preview was started by looking').toBe(0);
});
