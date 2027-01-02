/**
 * One chat on the timeline page, from the question to its deletion, for journeys that used the chat
 * list and the message editor of the page before it. Asking and reading are shared with the live-site
 * monitors (prod-smoke-timeline.ts); what only the journeys need lives here.
 * Architecture: docs/architecture/frontend/web-app.md
 */
import type { Locator, Page } from '@playwright/test';
import { expect } from './cookie-audit';

export { backToTimeline, openConversation, readAnswer, sendAsNewCard, writeQuestion } from './prod-smoke-timeline';

/** The card of a chat on the timeline. */
export const cardOf = (page: Page, chatId: string): Locator =>
	page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first();

/** Deletes the opened chat in its menu. The page returns to the timeline, where its card is gone. */
export async function deleteOpenChat(page: Page, chatId: string, shoot: (label: string) => Promise<void> = async () => {}): Promise<void> {
	await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chatId);
	await page.getByTestId('tl-more').click();
	const remove = page.getByTestId('tl-menu-delete');
	await expect(remove).toBeVisible();
	await shoot('menu-open');
	let asked = '';
	page.once('dialog', (dialog) => {
		asked = dialog.message();
		void dialog.accept();
	});
	await remove.click();
	await expect(page.getByTestId('tl-card-screen')).toHaveCount(0, { timeout: 15_000 });
	expect(asked, 'the page asks before it deletes').not.toBe('');
	await expect(page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`), 'the card is gone').toHaveCount(0, { timeout: 10_000 });
	await shoot('chat-deleted');
}
