/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=reading and editing a stored table, no sound is played or recorded
/**
 * A table opens as a grid from edge to edge, on a phone, an iPad and a laptop, light and dark: its
 * name and length in the header, sums worked out, letters and numbers that stay in view. Cells an
 * answer refers to are blue. Sorting and filtering are reached through the menu, editing through its
 * own button. A table with an earlier version keeps the current view. The chat is stored by a
 * client; no inference runs.
 */
import type { Page, TestInfo } from '@playwright/test';
import { settled } from './helpers/settled';
import { storeFinishedChats, type FinishedChat } from './helpers/store-finished-chats';

const { randomUUID } = require('node:crypto');
const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const { email, password, otpKey } = getTestAccount();
const DEVICES = [
	{ name: 'phone', size: { width: 390, height: 844 } },
	{ name: 'ipad', size: { width: 820, height: 1180 } },
	{ name: 'laptop', size: { width: 1280, height: 800 } }
] as const;
const TITLE = 'Trip budget';
const TABLE = [
	'| What | Who | Booked with | Euro |',
	'|---|---|---|---|',
	'| Train | Sam | the railway, seats by the window | 56 |',
	'| Hotel | Lea | the hotel itself | 178 |',
	'| Food | Both | nobody yet | 120 |',
	'| Museum | Sam | the museum | 58 |',
	'| Sum | | | =SUM(D1:D4) |'
].join('\n');

function chatOf(title: string, name: string, version = 1): FinishedChat {
	const id = randomUUID();
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title, question: 'Can you put that in a table?', icon: 'table', category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: 'sheet', embed_id: id })}\n${fence}\n\nHere it is.`,
		embeds: [{ id, type: 'sheet', appId: 'sheets', skillId: 'sheet', content: { type: 'sheet', app_id: 'sheets', skill_id: 'sheet', status: 'finished', title: name, table: TABLE, row_count: 5, col_count: 4, version_number: version } }]
	};
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: tooling
test('a table opens as a grid, and today\'s view stays one step away', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	const chat = chatOf('Weekend away', TITLE);
	const changed = chatOf('Next weekend', 'Packing list', 2);
	await storeFinishedChats(page, [chat, changed]);

	const full = page.getByTestId('tl-embed-full');
	const name = full.getByTestId('tl-full-title');
	const sheet = full.getByTestId('tl-sheet');
	const scroll = full.getByTestId('tl-page-scroll');
	const cell = (at: string) => sheet.locator(`[data-cell="${at}"]`);
	const open = async (theme: string, id = chat.id): Promise<void> => {
		await page.goto(`/dev/timeline?day=day&theme=${theme}&card=${id}&mode=chat`);
		const made = page.getByTestId('tl-chat-picture');
		await expect(made).toBeVisible({ timeout: 90_000 });
		await settled(page);
		await made.click();
		await expect(full).toBeVisible({ timeout: 30_000 });
	};

	for (const device of DEVICES) {
		await test.step(`the table on ${device.name}`, async () => {
			await page.setViewportSize(device.size);
			await open('light');
			await expect(name).toHaveText(TITLE, { timeout: 30_000 });
			await expect(full.getByTestId('tl-page-source')).toHaveText('5 rows');
			await expect(cell('A1')).toHaveText('Train');
			await expect(cell('D5'), 'the sum is worked out').toHaveText('412');
			await expect(cell('D1')).toHaveCSS('text-align', 'right');
			const edit = await full.getByTestId('tl-page-edit').boundingBox();
			expect(device.size.width - (edit?.x ?? 0) - (edit?.width ?? 0), 'the edit button stands at the right edge').toBeLessThanOrEqual(20);
			await shot(page, testInfo, `sheet-${device.name}`);
			const moved = await scroll.evaluate((el: Element) => {
				el.scrollLeft = 10_000;
				el.scrollTop = 10_000;
				return { left: el.scrollLeft, top: el.scrollTop, edge: el.getBoundingClientRect() };
			});
			expect(moved.top, 'the grid fills the screen').toBeGreaterThan(0);
			if (device.name === 'phone') {
				expect(moved.left, 'a wide table moves sideways').toBeGreaterThan(0);
				const letter = await sheet.getByText('D', { exact: true }).boundingBox();
				const row = await sheet.getByRole('rowheader', { name: '5', exact: true }).boundingBox();
				expect(Math.abs((letter?.y ?? -99) - moved.edge.y), 'the letters stay at the top').toBeLessThanOrEqual(2);
				expect(Math.abs((row?.x ?? -99) - moved.edge.x), 'the numbers stay at the side').toBeLessThanOrEqual(2);
				await shot(page, testInfo, 'sheet-moved');
			}
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
		});
	}

	await test.step('dark, the download, and the cells an answer refers to', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await open('dark');
		await expect(cell('A1')).toHaveText('Train', { timeout: 30_000 });
		await shot(page, testInfo, 'sheet-dark');
		const saved = page.waitForEvent('download', { timeout: 30_000 });
		await full.getByTestId('tl-page-download').click();
		expect((await saved).suggestedFilename()).toMatch(/\.xlsx$/);
		await page.keyboard.press('Escape');
		await expect(full).toHaveCount(0);
		// What a link to some cells asks for when it is pressed in an answer.
		await page.evaluate((embedId: string) => {
			document.dispatchEvent(new CustomEvent('embedfullscreen', { detail: { embedId, embedType: 'sheets-sheet', focusSheetRange: 'A2:B3' } }));
		}, chat.embeds[0].id ?? '');
		for (const at of ['A2', 'B3']) await expect(cell(at)).toHaveCSS('background-color', 'rgb(213, 222, 252)', { timeout: 30_000 });
		await expect(cell('A1')).not.toHaveCSS('background-color', 'rgb(213, 222, 252)');
		await shot(page, testInfo, 'sheet-used');
		await page.keyboard.press('Escape');
		await expect(full).toHaveCount(0);
	});

	await test.step('sorting is in the menu, and Back leads to the page again', async () => {
		await open('light');
		await full.getByTestId('tl-full-more').click();
		const actions = full.getByTestId('tl-full-menu').getByTestId('tl-full-action');
		for (const words of ['Copy', 'CSV']) await expect(actions.filter({ hasText: words }).first()).toBeVisible();
		await shot(page, testInfo, 'sheet-menu');
		await full.getByTestId('tl-full-in-view').click();
		await expect(full.getByTestId('tl-page')).toHaveCount(0);
		await expect(full.getByTestId('sheet-fullscreen')).toBeVisible();
		await shot(page, testInfo, 'sheet-view');
		await full.getByTestId('tl-full-back').click();
		await expect(sheet).toBeVisible();
	});

	await test.step('editing opens in the same place', async () => {
		await full.getByTestId('tl-page-edit').click();
		await expect(full.getByTestId('sheet-fullscreen')).toHaveAttribute('data-edit-mode', 'true', { timeout: 30_000 });
		await expect(full.getByTestId('sheet-fullscreen')).toBeVisible();
		await full.getByTestId(/^sheet-(live-)?cell$/).filter({ hasText: 'Train' }).first().click();
		await shot(page, testInfo, 'sheet-edit');
		await full.getByTestId('tl-full-back').click();
		await expect(full).toHaveCount(0);

		await open('light');
		await full.getByTestId('tl-full-more').click();
		await full.getByTestId('tl-full-menu').locator('[data-action="sheet-edit-toggle"]').click();
		await expect(full.getByTestId('tl-page'), 'the entry of the menu does not edit behind the page').toHaveCount(0);
		await expect(full.getByTestId('sheet-fullscreen')).toHaveAttribute('data-edit-mode', 'true');
		await expect(full.getByTestId('sheet-fullscreen')).toBeVisible();
	});

	await test.step('a table with an earlier version keeps the current view', async () => {
		await open('light', changed.id);
		await expect(name).toHaveText('Packing list', { timeout: 30_000 });
		await expect(full.getByTestId('tl-page')).toHaveCount(0);
	});
});
