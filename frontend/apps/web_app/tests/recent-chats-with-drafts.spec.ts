import type { Page } from '@playwright/test';
import { test, expect } from './helpers/cookie-audit';
import { focusComposer } from './helpers/composer-focus';
import { expectLocalDraftMarkdown, readLocalDraftMarkdown } from './helpers/cross-client-draft-sync';

// Existing Playwright helpers use CommonJS exports.
/* eslint-disable @typescript-eslint/no-require-imports */
const {
	loginToTestAccount,
	sendMessage,
	setChatSidebarOpen,
	startNewChat,
	waitForChatReady
} = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { getE2EDebugUrl, getTestAccount, withMockMarker } = require('./signup-flow-helpers');
/* eslint-enable @typescript-eslint/no-require-imports */

function openChatId(page: Page): string | null {
	return new URLSearchParams(new URL(page.url()).hash.slice(1)).get('chat-id');
}

// contract-test: supporting surface=gui.web assertions=daily-inspiration.start-row-rhythm,drafts.established-chat.presentation-unchanged
test('Continue keeps newly sent chats ahead of an older conversation with an unsent draft', async ({ page }, info) => {
	test.setTimeout(180_000);
	const { email, password, otpKey } = getTestAccount();
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 1280, height: 900 });
	await loginToTestAccount(page);
	await waitForChatReady(page);
	await setChatSidebarOpen(page, false);

	const row = page.getByTestId('recent-chats-scroll-container').filter({ visible: true });
	const editor = page.getByTestId('message-editor').filter({ visible: true }).last();

	async function sendNewChat(topic: string): Promise<string> {
		await startNewChat(page);
		await sendMessage(page, withMockMarker(`Give one tip about ${topic}.`, 'chat_flow_capital'));
		await expect.poll(() => openChatId(page)).toBeTruthy();
		return openChatId(page)!;
	}

	const older = await sendNewChat('pottery');
	const recent = await sendNewChat('gardening');
	const newest = await sendNewChat('kayaking');
	const draftText = 'Unsent follow-up about pottery';

	// Reopen the saved conversation so the composer is bound to its persisted history.
	await page.goto(getE2EDebugUrl(`/#chat-id=${older}`));
	await page.reload();
	await expect(page.getByTestId('message-user').last()).toContainText('Give one tip about pottery.');
	await focusComposer(page);
	const editable = editor.getByRole('textbox');
	await page.keyboard.type(draftText);
	await expectLocalDraftMarkdown(page, older, draftText, 'CONTINUE_OLDER_DRAFT');
	const chatIds = [newest, recent, older];
	const cards = row.locator('[data-chat-id]');
	async function expectRecentOrder(checkpoint: string): Promise<void> {
		await expect(row).toBeVisible();
		await expect.poll(() => cards.evaluateAll((nodes, ids) =>
			nodes.map((node) => node.getAttribute('data-chat-id')).filter((id) => id && ids.includes(id)),
			chatIds
		), { timeout: 25_000 }).toEqual(chatIds);
		await info.attach(checkpoint, { body: await row.screenshot(), contentType: 'image/png' });
	}

	async function showContinueFromNewest(): Promise<void> {
		await page.goto(getE2EDebugUrl(`/#chat-id=${newest}`));
		await expect(page.getByTestId('message-user').last()).toContainText('Give one tip about kayaking.');
		await startNewChat(page);
	}

	await showContinueFromNewest();
	await expectRecentOrder('with-saved-draft');

	await page.reload();
	await expect(page.locator('[data-hash-router-ready="true"]')).toBeVisible();
	await expect(editor).toBeVisible();
	if (!(await page.getByTestId('welcome-content').isVisible())) await startNewChat(page);
	await expectRecentOrder('after-reload');

	await row.locator(`[data-chat-id="${older}"]`).click();
	await focusComposer(page);
	await expect(editable).toContainText(draftText);
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.press('Backspace');
	await expect(editable).toHaveText('');
	await expect.poll(async () => (await readLocalDraftMarkdown(page, older)).markdown,
		{ timeout: 30_000 }).toBeNull();

	await showContinueFromNewest();
	await expectRecentOrder('after-clearing-draft');
});
