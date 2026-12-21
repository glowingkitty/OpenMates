/* eslint-disable @typescript-eslint/no-require-imports -- reuse the isolated auth and storage audit fixtures. */
const { test, expect } = require('./helpers/cookie-audit');
const { getTestAccount } = require('./signup-flow-helpers');
const { fillMessageEditor, focusMessageEditor, loginToTestAccount, startNewChat } = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
import type { Page, TestInfo } from '@playwright/test';
import {
	deriveApiUrl, expectBrowserDraftTransportOffline, installOfflineWebSocketControl,
	openDraft, readQueuedDraftChanges, readServerDraftWithBrowserKey,
} from './helpers/cross-client-draft-sync';

const { email, password, otpKey } = getTestAccount(1);

// contract-test: direct surface=gui.web assertions=chats.offline-outbox.ordered-replay,drafts.sync.version-authoritative
test('The saved draft notice disappears after its server receipt commits', async ({ page }: { page: Page }, info: TestInfo) => {
	test.setTimeout(240_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const base = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
	const api = deriveApiUrl(base);
	const transport = await installOfflineWebSocketControl(page);
	const editor = page.getByTestId('message-editor');
	const chat = page.getByTestId('active-chat-container');
	const initialDraft = 'Weekend packing list';
	const offlineEdit = ' — pack a rain jacket and a spare charger.';
	await loginToTestAccount(page, () => undefined, async () => undefined, { waitForEditor: true });
	try {
		await startNewChat(page);
		await fillMessageEditor(page, editor, initialDraft);
		await expect(chat).toHaveAttribute('data-current-chat-id', /^[0-9a-f-]{36}$/i);
		const draftChatId = (await chat.getAttribute('data-current-chat-id'))!;
		await expect.poll(async () => (await readServerDraftWithBrowserKey(page, api, draftChatId)).markdown, { timeout: 30_000 }).toBe(initialDraft);
		await expect.poll(() => readQueuedDraftChanges(page, draftChatId)).toEqual([]);
		const notice = page.getByTestId('notification').filter({ hasText: 'Syncing your saved draft changes' });
		await expect(notice).toBeHidden();

		await transport.setOffline(true);
		await expectBrowserDraftTransportOffline(page);
		await focusMessageEditor(editor);
		await editor.getByRole('textbox').press('End');
		await page.keyboard.insertText(offlineEdit);
		const offlineDraft = initialDraft + offlineEdit;
		await expect(editor).toContainText(offlineDraft);
		await expect.poll(async () => (await readQueuedDraftChanges(page, draftChatId)).length).toBeGreaterThan(0);
		await expect(notice).toBeHidden();
		await expect(page.getByTestId('notification').filter({ hasText: 'Change saved offline' })).toBeHidden();
		const ids = (await readQueuedDraftChanges(page, draftChatId)).map((row) => row.change_id);
		const beforeReplay = transport.frames.length;
		transport.holdOfflineReceipt();
		await transport.setOffline(false);
		await expect.poll(() => transport.frames.slice(beforeReplay).some((frame) =>
			frame.direction === 'received' && frame.type === 'offline_sync_complete' && frame.conflicts === 0 &&
			ids.every((id) => frame.successfulChangeIds.includes(id)),
		), { timeout: 45_000 }).toBe(true);
		await expect(notice).toBeVisible();
		await expect(notice).toBeInViewport();
		await info.attach('draft-sync-pending', { body: await page.screenshot(), contentType: 'image/png' });
		expect(await readQueuedDraftChanges(page, draftChatId)).not.toEqual([]);

		transport.releaseOfflineReceipt();
		await expect.poll(() => readQueuedDraftChanges(page, draftChatId), { timeout: 20_000 }).toEqual([]);
		await expect(notice).toBeHidden();
		await expect.poll(async () => (await readServerDraftWithBrowserKey(page, api, draftChatId)).markdown, { timeout: 30_000 }).toBe(offlineDraft);
		await openDraft(page, api, draftChatId, offlineDraft, true);
		await expect(editor).toContainText(offlineDraft);
		await info.attach('draft-sync-complete', { body: await page.screenshot(), contentType: 'image/png' });
	} finally {
		await page.context().setOffline(false);
	}
});
