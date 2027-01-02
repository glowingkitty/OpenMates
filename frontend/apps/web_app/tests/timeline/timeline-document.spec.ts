/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=reading and editing a stored document, no sound is played or recorded
/**
 * A document opens as a sheet of paper, on a phone, an iPad and a laptop, light and dark: its name
 * and length in the header with a download button, and the whole text. What an answer refers to is
 * marked. The edit button opens the current app's editor in the same place. A document with an
 * earlier version keeps the current view. The chat is stored by a client; no inference runs.
 */
import type { Locator, Page, TestInfo } from '@playwright/test';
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
const TITLE = 'Letter to the landlord';
const BLOCKS = [
	{ type: 'heading', level: 2, text: 'The heating in flat 12' },
	{ type: 'paragraph', text: 'Dear neighbour and landlord,' },
	{ type: 'paragraph', runs: [{ text: 'The heating in our living room has been ' }, { text: 'cold', bold: true }, { text: ' for eleven days. I told you about it twice in December.' }] },
	{ type: 'paragraph', text: 'At this time of year the room has to reach at least 20 degrees. This is what we measured:' },
	{ type: 'table', headers: ['Day', 'Morning', 'Evening'], rows: [['Monday', '14 degrees', '15 degrees'], ['Tuesday', '13 degrees', '15 degrees']] },
	{ type: 'paragraph', text: 'Please tell us by Monday:' },
	{ type: 'list', ordered: false, items: ['when somebody will come', 'how long the repair takes'] },
	{ type: 'paragraph', text: 'I am at home every day from 5 pm. Until it is repaired we will pay a lower rent.' },
	{ type: 'paragraph', text: 'Kind regards' }
];
const LAST = 'Kind regards';

function chatOf(title: string, name: string, version = 1): FinishedChat {
	const id = randomUUID();
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title, question: 'Can you write that for me?', icon: 'file-text', category: 'general_knowledge',
		at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: 'document', embed_id: id })}\n${fence}\n\nHere it is.`,
		embeds: [{ id, type: 'document', appId: 'docs', skillId: 'doc', content: { type: 'document', app_id: 'docs', skill_id: 'doc', status: 'finished', title: name, filename: 'letter.docx', docx_model: { blocks: BLOCKS }, version_number: version } }]
	};
}

/** The app gives every mark see-through letters; here they have to be drawn in ink. */
async function readable(mark: Locator): Promise<void> {
	await expect(mark).toHaveCSS('-webkit-text-fill-color', 'rgb(23, 25, 30)');
	await expect(mark).toHaveCSS('background-color', 'rgb(213, 222, 252)');
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: tooling
test('a document opens as a sheet of paper and is edited from there', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	const chat = chatOf('Cold flat', TITLE);
	const changed = chatOf('Warm flat', 'Thank you letter', 2);
	await storeFinishedChats(page, [chat, changed]);

	const full = page.getByTestId('tl-embed-full');
	const name = full.getByTestId('tl-full-title');
	const sheet = full.getByTestId('tl-document');
	const edit = full.getByTestId('tl-page-edit');
	const open = async (theme: string, id = chat.id): Promise<void> => {
		await page.goto(`/dev/timeline?day=day&theme=${theme}&card=${id}&mode=chat`);
		const made = page.getByTestId('tl-chat-picture');
		await expect(made).toBeVisible({ timeout: 90_000 });
		await settled(page);
		await made.click();
		await expect(full).toBeVisible({ timeout: 30_000 });
	};

	for (const device of DEVICES) {
		await test.step(`the document on ${device.name}`, async () => {
			await page.setViewportSize(device.size);
			await open('light');
			await expect(name).toHaveText(TITLE, { timeout: 30_000 });
			await expect(full.getByTestId('tl-page-source')).toHaveText(/^\d+ words$/);
			for (const words of ['The heating in flat 12', 'cold for eleven days', '13 degrees', 'how long the repair takes']) await expect(sheet).toContainText(words);
			await expect(sheet).toHaveCSS('color', 'rgb(27, 29, 34)');
			expect(await full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollWidth - el.clientWidth), 'pixels cut off at the side').toBeLessThanOrEqual(0);
			await expect(edit).toBeVisible();
			await shot(page, testInfo, `document-${device.name}`);
			const last = sheet.getByText(LAST);
			await last.scrollIntoViewIfNeeded();
			await full.getByTestId('tl-page-scroll').evaluate((el: Element) => (el.scrollTop = el.scrollHeight));
			const [end, button] = [await last.boundingBox(), await edit.boundingBox()];
			expect((end?.y ?? 0) + (end?.height ?? 0), 'the edit button never covers the last line').toBeLessThanOrEqual(button?.y ?? 0);
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
		});
	}

	await test.step('dark: the paper stays white, and the header downloads the file', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await open('dark');
		await expect(sheet).toHaveCSS('color', 'rgb(27, 29, 34)', { timeout: 30_000 });
		await shot(page, testInfo, 'document-dark');
		const saved = page.waitForEvent('download', { timeout: 30_000 });
		await full.getByTestId('tl-page-download').click();
		expect((await saved).suggestedFilename()).toBe('letter.docx');
		await full.getByTestId('tl-full-more').click();
		const actions = full.getByTestId('tl-full-menu').getByTestId('tl-full-action');
		for (const words of ['Copy', 'Download']) await expect(actions.filter({ hasText: words }).first()).toBeVisible();
		await page.keyboard.press('Escape');
	});

	await test.step('the words an answer refers to are marked, also over a bold word', async () => {
		await page.keyboard.press('Escape');
		await expect(full).toHaveCount(0);
		// What a link to a part of the document asks for when it is pressed in an answer.
		await page.evaluate((embedId: string) => {
			document.dispatchEvent(new CustomEvent('embedfullscreen', { detail: { embedId, embedType: 'docs-doc', highlightQuoteText: 'been cold for eleven days' } }));
		}, chat.embeds[0].id ?? '');
		const used = full.getByTestId('tl-page-used');
		await expect(used.first()).toBeInViewport({ timeout: 30_000 });
		expect((await used.allTextContents()).join('')).toBe('been cold for eleven days');
		await readable(used.first());
		await shot(page, testInfo, 'document-used');
		await page.keyboard.press('Escape');
		await expect(full).toHaveCount(0);

		// The page of a website marks them the same way.
		await page.evaluate(() => {
			const decodedContent = { type: 'website', url: 'https://example.org/heating', title: 'Heating in winter', description: 'A flat has to be warm. Living rooms have to reach 20 degrees during the day.' };
			document.dispatchEvent(new CustomEvent('embedfullscreen', { detail: { embedId: '', embedType: 'web-website', decodedContent, highlightQuoteText: 'have to reach 20 degrees' } }));
		});
		await expect(used).toHaveText('have to reach 20 degrees', { timeout: 30_000 });
		await readable(used);
		await shot(page, testInfo, 'website-used');
	});

	await test.step('editing opens in the same place', async () => {
		await open('light');
		await edit.click();
		const editor = full.getByTestId('docs-editor-content');
		await expect(editor).toBeVisible({ timeout: 30_000 });
		await expect(editor).toContainText('eleven days');
		await expect(full.getByTestId('tl-page')).toHaveCount(0);
		await shot(page, testInfo, 'document-edit');
		await full.getByTestId('tl-full-back').click();
		await expect(full).toHaveCount(0);
	});

	await test.step('a document with an earlier version keeps the current view', async () => {
		await open('light', changed.id);
		await expect(name).toHaveText(/letter/, { timeout: 30_000 });
		await expect(full.getByTestId('tl-page')).toHaveCount(0);
	});
});
