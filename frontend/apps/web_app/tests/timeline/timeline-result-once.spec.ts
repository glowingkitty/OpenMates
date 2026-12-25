/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=stored chats only, no sound is played or recorded
/**
 * A result that is the picture of its answer does not stand a second time in the words, whatever its
 * kind; a tap on the picture opens it. Of two results in one answer the other one stays in the words,
 * and a result no picture can be drawn from stays there too. Real signed-in account, real stack; a
 * client stores the chats beforehand, and every drawn frame from the opening on is looked at, so a
 * preview that is seen first and taken out later fails the test as well.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';
import type { FinishedChat, StoredEmbed } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { storeFinishedChats } = require('./helpers/store-finished-chats');

const { email, password, otpKey } = getTestAccount();

/** `seen`: words the picture shows. */
type Kind = { name: string; type: string; app: string; words: string; seen: string; content: Record<string, unknown> };
const KINDS: Kind[] = [
	{
		name: 'mail', type: 'mail', app: 'mail', words: 'The mail to Ada is ready.', seen: 'Keys for the garden',
		content: { receiver: 'Ada', subject: 'Keys for the garden', content: 'Hi Ada,\n\nthe keys are with the neighbour.\n\nBest,\nMax' }
	},
	{
		name: 'document', type: 'document', app: 'docs', words: 'The moving list is ready.', seen: 'Moving list',
		content: {
			title: 'Moving list', filename: 'moving.docx', html: '<h1>Moving list</h1><ul><li>Boxes</li><li>Van</li></ul>', word_count: 4,
			docx_model: { blocks: [{ type: 'heading', level: 1, text: 'Moving list' }, { type: 'list', items: ['Boxes', 'Van', 'Keys'] }] }
		}
	},
	{
		name: 'table', type: 'sheet', app: 'sheets', words: 'The tent costs the most.', seen: 'Camping costs',
		content: { title: 'Camping costs', code: '| Thing | Price |\n|---|---|\n| Tent | 120 € |\n| Lamp | 20 € |', row_count: 2, col_count: 2 }
	},
	{
		name: 'code', type: 'code', app: 'code', words: 'It prints 5050.', seen: 'range(1, 101)',
		content: { language: 'python', filename: 'sum.py', code: 'print(sum(range(1, 101)))', line_count: 1 }
	},
	{
		name: 'event', type: 'calendar_event', app: 'calendar', words: 'The workshop is in the calendar.', seen: 'Open workshop',
		content: {
			openmatesType: 'calendar_event', schemaVersion: 1, context_events: [],
			primary_event: { title: 'Open workshop', start: '2027-03-15T10:00:00+01:00', end: '2027-03-15T12:00:00+01:00', timezone: 'Europe/Brussels', location: 'Brussels' }
		}
	}
];
const FENCE = '`'.repeat(3);
const named = (type: string, id: string): string => `${FENCE}json\n${JSON.stringify({ type, embed_id: id })}\n${FENCE}`;
const stored = ({ type, app, content }: Kind): StoredEmbed => ({
	id: randomUUID(), type, appId: app, skillId: type, content: { type, app_id: app, skill_id: type, status: 'finished', ...content }
});
const chatWith = (title: string, answer: string, embeds: StoredEmbed[], age: number): FinishedChat => ({
	id: randomUUID(), title, question: `Please help me with this: ${title}`, answer, icon: 'file-text', category: 'general_knowledge',
	at: Math.floor(Date.now() / 1000) - age, embeds
});

type Watching = Window & { __most?: number };
/** From the first drawn frame of every page on: the most previews that stood in the opened chat at once. */
const watchPreviews = (): void => {
	const own = window as Watching;
	own.__most = 0;
	const look = (): void => {
		const seen = document.querySelectorAll('[data-testid="tl-chat-thread"] [data-testid="embed-preview"]').length;
		own.__most = Math.max(own.__most ?? 0, seen);
		requestAnimationFrame(look);
	};
	requestAnimationFrame(look);
};
const mostSeen = (page: Page): Promise<number> => page.evaluate(() => (window as Watching).__most ?? 0);

async function openChat(page: Page, chat: FinishedChat, words: string): Promise<void> {
	await page.goto(`/dev/timeline?day=day&card=${chat.id}&mode=chat`);
	await expect(page.getByTestId('tl-msg-assistant')).toContainText(words, { timeout: 90_000 });
}
const attach = async (page: Page, testInfo: TestInfo, name: string): Promise<void> =>
	testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });

// contract-test: tooling
test('a result that is the picture of its answer stands there once', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const single = KINDS.map((kind, i) => {
		const embed = stored(kind);
		return { kind, chat: chatWith(`One ${kind.name}`, `${named(kind.type, embed.id)}\n\n${kind.words}`, [embed], 600 - i * 10) };
	});
	const [mail, , table] = KINDS;
	const [sent, costs] = [stored(mail), stored(table)];
	const both = chatWith('Mail and table', `${named(mail.type, sent.id)}\n\nAnd the costs:\n\n${named(table.type, costs.id)}`, [sent, costs], 60);
	const unknown = stored({ name: 'archive', type: 'file', app: 'file', words: '', seen: '', content: { filename: 'photos.zip', size_bytes: 2048 } });
	const kept = chatWith('A file', `${named('file', unknown.id)}\n\nThe archive has all photos.`, [unknown], 50);

	await page.setViewportSize({ width: 390, height: 844 });
	await page.addInitScript(watchPreviews);
	await loginToTestAccount(page);
	const helper = await page.context().newPage();
	await helper.goto('/dev/timeline?day=day');
	await expect(helper.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await storeFinishedChats(helper, [...single.map((s) => s.chat), both, kept]);
	await helper.close();
	const previews = page.getByTestId('tl-chat-thread').getByTestId('embed-preview');
	const above = page.getByTestId('tl-chat-picture');

	for (const [device, width, height] of [['phone', 390, 844], ['laptop', 1280, 800]] as const) {
		await page.setViewportSize({ width, height });
		for (const { kind, chat } of single) {
			await test.step(`${kind.name}, ${device}: once, as the picture, and a tap opens it`, async () => {
				await openChat(page, chat, kind.words);
				await expect(above).toHaveAttribute('data-made', 'drawn', { timeout: 60_000 });
				await expect(above).toContainText(kind.seen);
				await expect(previews).toHaveCount(0);
				expect(await mostSeen(page), 'its preview was seen in no frame').toBe(0);
				await attach(page, testInfo, `once-${kind.name}-${device}`);
				await above.click();
				const open = page.getByTestId('tl-embed-full');
				await expect(open).toBeVisible({ timeout: 30_000 });
				await expect(open).toContainText(kind.seen);
				await attach(page, testInfo, `open-${kind.name}-${device}`);
				if (kind.name !== 'event') return;
				const column = await open.getByTestId('embeds-results-view-calendar-time-column').boundingBox();
				const hour = open.getByTestId('embeds-results-view-calendar-hour').first();
				await expect(hour).toHaveText('10:00');
				const words = await hour.boundingBox();
				expect(words && column && words.x >= column.x, 'the hours are not cut at the left').toBe(true);
			});
		}
		await test.step(`two results, ${device}: the last one is the picture, the other stays in the words`, async () => {
			await openChat(page, both, 'And the costs:');
			await expect(above).toContainText(table.seen, { timeout: 60_000 });
			await expect(previews).toHaveCount(1);
			await expect(previews).toContainText(mail.seen);
			expect(await mostSeen(page), 'the table was seen in the words in no frame').toBe(1);
			await attach(page, testInfo, `two-results-${device}`);
		});
		await test.step(`no picture can be made of it, ${device}: it stays in the words`, async () => {
			await openChat(page, kept, 'The archive has all photos.');
			await expect(previews).toHaveCount(1);
			await expect(above).toHaveCount(0);
			await attach(page, testInfo, `kept-${device}`);
		});
	}
});
