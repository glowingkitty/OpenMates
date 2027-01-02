/**
 * The start page deletes whole chats only. This writes the open deletion of one message down as the
 * app does it (services/pendingChatDeletions.ts); the next start of the page sends the real request.
 * It proves the request and what follows it, never a button.
 */
import type { Page } from '@playwright/test';

export async function noteMessageDeletion(page: Page, chatId: string, messageId: string): Promise<void> {
	await page.evaluate((note) => localStorage.setItem('openmates_pending_message_deletions', JSON.stringify([note])),
		{ chat_id: chatId, message_id: messageId, embed_ids: [] as string[] });
}
