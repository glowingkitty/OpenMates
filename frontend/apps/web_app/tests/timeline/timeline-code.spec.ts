/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=reading a stored code file, no sound is played or recorded
/**
 * A code file opens in the page frame, on a phone, an iPad and a laptop, light and dark: its name,
 * language and length, the code on a dark ground, and what its last run wrote. The main button
 * leads to the run in the current app's view, and Back leads to the page again. A file with an
 * earlier version keeps the current view. The chat is stored by a client; no code and no inference runs.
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
const CODE = [
	'# Split a bill with a tip',
	'def share(bill, people, tip=0.1):',
	'    total = bill * (1 + tip)',
	'    return round(total / people, 2)',
	'',
	'bill = 26.20',
	'people = 4',
	'',
	'if people < 1:',
	'    raise ValueError("Somebody has to pay")',
	'',
	'print("Each person pays", share(bill, people), "and nobody has to work it out at the table")'
].join('\n');
const WRITTEN = 'Each person pays 7.2 and nobody has to work it out at the table';

function chatOf(title: string, filename: string, language: string, code: string, version = 1): FinishedChat {
	const id = randomUUID();
	const fence = '`'.repeat(3);
	return {
		id: randomUUID(), title, question: 'Can you write that for me?', icon: 'code', category: 'software_development',
		at: Math.floor(Date.now() / 1000) - 600,
		answer: `${fence}json\n${JSON.stringify({ type: 'code', embed_id: id })}\n${fence}\n\nHere it is.`,
		embeds: [{ id, type: 'code', appId: 'code', skillId: 'code', content: { type: 'code', app_id: 'code', skill_id: 'code', status: 'finished', code, language, filename, line_count: code.split('\n').length, version_number: version } }]
	};
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
	await settled(page);
	await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

// contract-test: tooling
test('a code file opens in its own page, and its run leads back to it', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize(DEVICES[0].size);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	const chat = chatOf('Splitting the bill', 'tip.py', 'python', CODE);
	const changed = chatOf('Days until the party', 'party.py', 'python', 'print("12 days")', 2);
	await storeFinishedChats(page, [chat, changed]);

	const full = page.getByTestId('tl-embed-full');
	const title = full.getByTestId('tl-page-title');
	const code = full.getByTestId('tl-code');
	const result = full.getByTestId('tl-code-result');
	const go = full.getByTestId('tl-page-go');
	const open = async (theme: string, id = chat.id): Promise<void> => {
		await page.goto(`/dev/timeline?day=day&theme=${theme}&card=${id}&mode=chat`);
		const made = page.getByTestId('tl-chat-picture');
		await expect(made).toBeVisible({ timeout: 90_000 });
		await settled(page);
		await made.click();
		await expect(full).toBeVisible({ timeout: 30_000 });
	};
	/** The output of an earlier run arrives as its own record, not inside the code. */
	const ranBefore = (): Promise<void> =>
		page.evaluate(
			([embedId, chatId, words]: string[]) => {
				const now = Date.now();
				const at = now / 1000;
				const events = [{ kind: 'status', text: 'Running tip.py\n', timestamp: at }, { kind: 'stdout', text: `${words}\n`, timestamp: at }, { kind: 'status', text: 'Exited with code 0\n', timestamp: at }];
				const detail = { id: crypto.randomUUID(), embed_id: embedId, chat_id: chatId, output: `${words}\n`, status: 'finished', events, saved_at: now, created_at: Math.floor(at), updated_at: Math.floor(at) };
				window.dispatchEvent(new CustomEvent('codeRunOutputSynced', { detail }));
			},
			[chat.embeds[0].id ?? '', chat.id, WRITTEN]
		);

	for (const { name, size } of DEVICES) {
		await test.step(`the code on ${name}`, async () => {
			await page.setViewportSize(size);
			await open('light');
			await expect(title).toHaveText('tip.py', { timeout: 30_000 });
			await expect(full.getByTestId('tl-full-title')).toHaveText('Code');
			await expect(full.getByTestId('tl-page-source')).toHaveText('Python, 12 lines');
			expect((await code.innerText()).replace(/\s+/g, ' ').trim(), 'the whole code, in order').toBe(CODE.replace(/\s+/g, ' ').trim());
			await expect(result, 'nothing is said about a run that never happened').toHaveCount(0);
			await expect(go).toHaveText('Run code');
			expect(await full.getByTestId('tl-page-scroll').evaluate((el: Element) => el.scrollWidth - el.clientWidth), 'pixels cut off at the side').toBeLessThanOrEqual(0);
			if (name === 'phone') {
				const moved = await code.evaluate((el: Element) => {
					el.scrollLeft = 10_000;
					const by = el.scrollLeft;
					el.scrollLeft = 0;
					return by;
				});
				expect(moved, 'a wide line is reached by scrolling the code alone').toBeGreaterThan(0);
			}
			await shot(page, testInfo, `code-${name}`);

			await ranBefore();
			await expect(result).toContainText(WRITTEN);
			await expect(result).not.toContainText('Exited');
			await expect(go).toHaveText('Show output');
			await shot(page, testInfo, `code-result-${name}`);

			await go.click();
			await expect(full.getByTestId('code-run-output')).toContainText(WRITTEN, { timeout: 30_000 });
			await expect(full.getByTestId('code-run-output')).toBeInViewport();
			await expect(title).toHaveCount(0);
			await shot(page, testInfo, `code-run-${name}`);
			await full.getByTestId('tl-full-back').click();
			await expect(title, 'one step back leads to the page').toHaveText('tip.py');
			await expect(go, 'the run can be opened again').toHaveText('Show output');
			await page.keyboard.press('Escape');
			await expect(full).toHaveCount(0);
		});
	}

	await test.step('dark, the menu, and the chat about the file', async () => {
		await page.setViewportSize(DEVICES[0].size);
		await open('dark');
		await expect(title).toHaveText('tip.py', { timeout: 30_000 });
		await ranBefore();
		await expect(result).toContainText(WRITTEN);
		await shot(page, testInfo, 'code-dark');
		await full.getByTestId('tl-full-more').click();
		const actions = full.getByTestId('tl-full-menu').getByTestId('tl-full-action');
		for (const words of ['Copy', 'Download']) await expect(actions.filter({ hasText: words }).first()).toBeVisible();
		await shot(page, testInfo, 'code-menu');
		await page.keyboard.press('Escape');
		await full.getByTestId('tl-page-talk').click();
		await expect(page.getByTestId('tl-page-pin')).toContainText('tip.py');
		await shot(page, testInfo, 'code-talk');
	});

	await test.step('a file with an earlier version keeps the current view', async () => {
		await open('light', changed.id);
		await expect(full.getByTestId('tl-full-title')).toHaveText(/party\.py/, { timeout: 30_000 });
		await expect(full.getByTestId('tl-page')).toHaveCount(0);
	});
});
