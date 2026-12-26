/**
 * Sign-up and account deletion on the timeline, the app's page at "/". A visitor sees either the
 * first screen, where the profile picture leads to the login, or the login itself. The forms are the
 * app's own on both pages, so only the way to them and the marks for signed in and out live here.
 */
import type { Page } from '@playwright/test';
import { expect } from './cookie-audit';
import { passWelcomeCard } from './welcome-card';
import { asked, received, repliesTo, type QuestionFrame } from './timeline-question-frames';
import { expectTimelineShell, expectSettingsPage, openTimelineSettings, openSettingsBySearch, openBilling, closeTimelineSettings } from './timeline-settings';

/** From the page a visitor sees to the login, whose tabs lead to sign-up. */
async function openTimelineLogin(page: Page): Promise<void> {
	await expectTimelineShell(page);
	const login = page.getByTestId('login-tabs');
	const welcome = page.getByTestId('tl-welcome-login');
	if (!(await login.or(welcome).first().isVisible())) await page.getByTestId('tl-profile').click();
	await passWelcomeCard(page, 15000);
	await expect(login).toBeVisible({ timeout: 15000 });
}

/** The timeline belongs to a signed-in person: the server confirmed who this is. */
async function expectSignedInTimeline(page: Page, timeout = 60000): Promise<void> {
	await expect(page.locator('[data-testid="tl-ready"][data-phase="signedIn"][data-confirmed="true"]')).toBeVisible({ timeout });
	await expect(page.getByTestId('tl-signed-out')).toHaveCount(0);
	await expectTimelineShell(page);
}

/** Nobody is signed in any more: Settings is closed and the login can be reached. */
async function expectSignedOutTimeline(page: Page, timeout = 30000): Promise<void> {
	await expect(page.locator('[data-phase="signedIn"]')).toHaveCount(0, { timeout });
	await expect(page.getByTestId('tl-settings')).not.toBeVisible({ timeout: 10000 });
	await openTimelineLogin(page);
	await expect(page.getByTestId('tab-login')).toBeVisible({ timeout: 10000 });
}

/** Settings, Billing, Buy credits, then the first amount. */
async function openFirstCreditsOffer(page: Page): Promise<void> {
	const billing = await openBilling(page);
	await billing.getByRole('menuitem', { name: /buy credits/i }).click();
	const offers = await expectSettingsPage(page, 'billing/buy-credits');
	await offers.locator('[data-testid="menu-item"][role="menuitem"]').first().click();
}

/** Opens Settings and waits until its credits row shows more than nothing. Gives the number back. */
async function readCreditsAboveZero(page: Page): Promise<number> {
	await closeTimelineSettings(page);
	await openTimelineSettings(page);
	const row = page.getByTestId('tl-set-credits');
	await expect(row).toBeVisible({ timeout: 20000 });
	const read = async () => Number.parseInt(((await row.textContent()) || '').replace(/[^\d]/g, ''), 10) || 0;
	await expect.poll(read, { timeout: 30000 }).toBeGreaterThan(0);
	return read();
}

/** Settings, its search, then the page that deletes the account. */
async function openDeleteAccount(page: Page): Promise<void> {
	await closeTimelineSettings(page);
	await openSettingsBySearch(page, 'delete account', /delete/i, 'account/delete');
	await expect(page.getByTestId('delete-account-container')).toBeVisible({ timeout: 15000 });
}

/** How long a sent question is watched for a late refusal of the server. */
const REFUSAL_WATCH_MS = 8_000;
const NOT_SENT = 'Not sent yet';

/**
 * The first question of a new account: typed into the field, sent, taken by the server, and there
 * with the person's own words, with `reload` also after the page is loaded again. That needs "stay
 * logged in": without it loading the page again signs out. The reload comes after the server has the
 * question; a reload before that is timeline/timeline-reload-after-send.spec.ts. Whether the
 * question is answered depends on credits, not on this.
 */
async function askFirstQuestion(
	page: Page,
	question: string,
	{ reload, frames }: { reload: boolean; frames: QuestionFrame[] }
): Promise<void> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click();
	await field.click();
	await page.keyboard.insertText(question);
	await expect(field).toHaveText(question);
	await page.getByTestId('tl-send').click();

	const card = page.locator('[data-testid="tl-card"][data-card-id]');
	await expect(card, 'the question has one card').toHaveCount(1, { timeout: 60000 });
	await expect(page.getByTestId('tl-not-sent'), 'the question was not refused').toHaveCount(0);
	const id = (await card.getAttribute('data-card-id')) ?? '';
	await expect.poll(() => received(frames, 'chat_message_confirmed', id).length > 0, { message: 'the server confirmed the question', timeout: 30000 }).toBe(true);
	await expect.poll(() => received(frames, 'ai_task_initiated', id).length > 0, { message: 'the server started on the answer', timeout: 30000 }).toBe(true);

	const beforeReload = frames.length;
	if (reload) {
		await page.reload();
		await expectSignedInTimeline(page);
	}
	const kept = page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`);
	await expect(kept, reload ? 'the card is still there after loading the page again' : 'the card is there').toBeVisible({ timeout: 60000 });
	await kept.click();
	const opened = page.getByTestId('tl-card-screen');
	await expect(opened).toHaveAttribute('data-card-id', id);
	if ((await opened.getAttribute('data-mode')) !== 'chat') await page.getByTestId('tl-open-chat').click();
	await expect(page.getByTestId('tl-msg-user')).toHaveCount(1, { timeout: 30000 });
	await expect(page.getByTestId('tl-msg-user')).toContainText(question);
	await expect(page.getByTestId('tl-msg-refused'), 'the server took the question').toHaveCount(0);
	await expect(opened, 'nor does the conversation say that it was not sent').not.toContainText(NOT_SENT);
	await page.getByTestId('tl-back').click();
	await expect(opened).toHaveCount(0);

	// The server may refuse a question seconds after the card stands there, so one look is not enough:
	// the words are waited for, and only their absence for the whole time is good.
	const refusedLate = await kept
		.getByText(NOT_SENT)
		.first()
		.waitFor({ state: 'visible', timeout: REFUSAL_WATCH_MS })
		.then(
			() => true,
			(error: Error) => {
				if (error.name !== 'TimeoutError') throw error;
				return false;
			}
		);
	expect(refusedLate, 'the card never says that the question was not sent').toBe(false);
	// A confirmed question is normally not sent again. If it is, the server's reply belongs to the check.
	for (const again of asked(frames, id, beforeReload)) {
		await expect.poll(() => repliesTo(frames, again).length, { message: 'the server replied to the repeated question', timeout: 30000 }).toBeGreaterThan(0);
		expect(repliesTo(frames, again).filter((f) => f.type === 'error'), 'the repeated question was not refused').toEqual([]);
	}
	await expect(kept, 'and nothing says so after that reply').not.toContainText(NOT_SENT);
	await expect(kept, 'the card is still there').toBeVisible();
}

export {
	openTimelineLogin,
	expectSignedInTimeline,
	expectSignedOutTimeline,
	openFirstCreditsOffer,
	readCreditsAboveZero,
	openDeleteAccount,
	askFirstQuestion
};
