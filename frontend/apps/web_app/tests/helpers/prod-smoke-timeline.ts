/**
 * The live-site monitors run from newest dev against the released app, so around a release they meet
 * either page: the timeline or the app before it. Which one is there is decided once per run and
 * logged. This file holds the timeline's half; after it was chosen none of its checks is optional.
 * Architecture: docs/architecture/frontend/web-app.md
 */
import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect } from './cookie-audit';
import { closeTimelineSettings, expectTimelineShell, openTimelineSettings } from './timeline-settings';
import { expectSignedInTimeline, expectSignedOutTimeline, openDeleteAccount, openTimelineLogin, readCreditsAboveZero } from './timeline-signup';

type LivePage = 'timeline' | 'previous';
type Log = (message: string, meta?: Record<string, unknown>) => void;

/** `tl-root` is the timeline before its cards are read or with nobody signed in, `tl-ready` after. */
const TIMELINE = '[data-testid="tl-ready"], [data-testid="tl-root"]';
const PREVIOUS = '[data-testid="header-login-signup-btn"], [data-testid="message-editor"]';

/** Says which page the site serves. Neither of them within the time is a failure. */
async function whichLivePage(page: Page, timeout: number): Promise<LivePage> {
	const either = page.locator(`${TIMELINE}, ${PREVIOUS}`).first();
	await expect(either, 'the site shows the timeline or the page before it').toBeAttached({ timeout });
	const live: LivePage = (await page.locator(TIMELINE).count()) > 0 ? 'timeline' : 'previous';
	console.log(`[PROD_SMOKE] page on ${new URL(page.url()).origin}: ${live}`);
	return live;
}

/** Notes every Send button that is disabled before Send was pressed. Call before the page loads. */
async function watchDisabledTimelineSend(page: Page): Promise<() => Promise<string[]>> {
	await page.addInitScript(() => {
		const seen: string[] = [];
		Object.assign(window, { __tlDisabledSend: seen });
		new MutationObserver(() => {
			for (const send of document.querySelectorAll<HTMLButtonElement>('[data-testid="tl-send"]')) {
				if (send.disabled) seen.push(send.outerHTML.slice(0, 160));
			}
		}).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });
	});
	return () => page.evaluate(() => (window as unknown as { __tlDisabledSend: string[] }).__tlDisabledSend);
}

/** Writes a question into the field, without sending it. */
async function writeQuestion(page: Page, question: string): Promise<Locator> {
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click();
	await field.click();
	await field.pressSequentially(question);
	await expect(field).toHaveText(question);
	const send = page.getByTestId('tl-send');
	await expect(send).toBeVisible();
	await expect(send).toBeEnabled();
	return send;
}

const cardIds = (page: Page): Promise<string[]> =>
	page.locator('[data-testid="tl-card"][data-card-id]').evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card-id') ?? ''));

/** Presses Send and waits for the one new card. Gives its id back. */
async function sendAsNewCard(page: Page, send: Locator): Promise<string> {
	const before = new Set(await cardIds(page));
	await send.click();
	const added = async () => [...new Set(await cardIds(page))].filter((id) => !before.has(id));
	await expect.poll(async () => (await added()).length, { message: 'the question has one new card', timeout: 60_000 }).toBe(1);
	return (await added())[0];
}

/** Opens the conversation of a card, as a person does. */
async function openConversation(page: Page, id: string): Promise<void> {
	await page.locator(`[data-testid="tl-card"][data-card-id="${id}"]`).first().click();
	const opened = page.getByTestId('tl-card-screen');
	await expect(opened).toHaveAttribute('data-card-id', id, { timeout: 30_000 });
	if ((await opened.getAttribute('data-mode')) !== 'chat') await page.getByTestId('tl-open-chat').click();
	await expect(page.getByTestId('tl-msg-user').first()).toBeVisible({ timeout: 30_000 });
}

/** The finished answer of the opened conversation. */
async function readAnswer(page: Page, timeout: number): Promise<string> {
	const answer = page.getByTestId('tl-msg-assistant').last();
	await expect(answer).toBeVisible({ timeout });
	await expect(answer).not.toBeEmpty({ timeout });
	await expect(answer, 'the answer is finished').not.toHaveAttribute('data-streaming', 'true', { timeout });
	await expect(page.getByTestId('tl-msg-refused'), 'the question was not refused').toHaveCount(0);
	return ((await answer.textContent()) ?? '').trim();
}

async function backToTimeline(page: Page): Promise<void> {
	await page.getByTestId('tl-back').click();
	await expect(page.getByTestId('tl-card-screen')).toHaveCount(0);
}

const attach = async (page: Page, testInfo: TestInfo, name: string): Promise<void> =>
	testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' });

/** A visitor without an account asks and gets a real answer. */
async function guestAsksOnTimeline(
	page: Page,
	testInfo: TestInfo,
	{ streamRequests, disabledSend }: { streamRequests: string[]; disabledSend: () => Promise<string[]> }
): Promise<void> {
	await expect(page.getByTestId('tl-ready'), 'a fresh signed-out browser may ask, it is not sent to the login').toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId('tl-signed-out')).toHaveCount(0);
	const send = await writeQuestion(page, 'What is the capital of France? Answer in one word.');
	await attach(page, testInfo, 'guest-composer-before-send');
	await expect(page.getByTestId('tl-needs-account'), 'a fresh signed-out browser must get Send, not Sign up').toHaveCount(0);
	expect(await disabledSend(), 'no disabled Send before sending').toEqual([]);

	const id = await sendAsNewCard(page, send);
	await expect.poll(() => streamRequests.length, { message: 'Send must reach the guest chat endpoint', timeout: 30_000 }).toBeGreaterThan(0);
	await expect(page.getByTestId('tl-needs-account'), 'free allowance used up: visitors are asked to sign up instead of getting an answer').toHaveCount(0);
	await openConversation(page, id);
	expect(await readAnswer(page, 90_000)).toMatch(/paris/i);
	await attach(page, testInfo, 'guest-reply');
}

interface SignupTools {
	email: string;
	username: string;
	password: string;
	log: Log;
	shoot: (page: Page, label: string) => Promise<void>;
	setToggleChecked: (toggle: Locator, checked: boolean) => Promise<void>;
	assertNoMissingTranslations: (page: Page) => Promise<void>;
	/** The six digits of the next mail to the new address. */
	mailedCode: (receivedAfter: string) => Promise<string | null>;
}

async function signUpOnTimeline(page: Page, t: SignupTools): Promise<void> {
	await openTimelineLogin(page);
	await page.getByTestId('login-tabs').getByRole('button', { name: /sign up/i }).click();
	await t.assertNoMissingTranslations(page);
	await t.shoot(page, 'basics-step');
	const email = page.locator('input[type="email"][autocomplete="email"]');
	await expect(email).toBeVisible({ timeout: 15_000 });
	await email.fill(t.email);
	await page.locator('input[autocomplete="username"]').fill(t.username);
	await t.setToggleChecked(page.locator('#terms-agreed-toggle'), true);
	await t.setToggleChecked(page.locator('#privacy-agreed-toggle'), true);

	const requestedAt = new Date().toISOString();
	await page.getByRole('button', { name: /create new account/i }).click();
	await expect(page.getByRole('link', { name: /open mail app/i })).toBeVisible({ timeout: 20_000 });
	const code = await t.mailedCode(requestedAt);
	expect(code, 'Expected a 6-digit email confirmation code.').toBeTruthy();
	await page.locator('input[inputmode="numeric"][maxlength="6"]').fill(code ?? '');
	t.log('Filled email confirmation code.');

	const option = page.locator('#signup-password-option');
	await expect(option).toBeVisible({ timeout: 15_000 });
	await option.click();
	const passwords = page.locator('input[autocomplete="new-password"]');
	await expect(passwords).toHaveCount(2);
	await passwords.nth(0).fill(t.password);
	await passwords.nth(1).fill(t.password);
	await page.locator('#signup-password-continue').click();
}

async function logInOnTimeline(page: Page, t: SignupTools): Promise<void> {
	await page.getByTestId('tab-login').click();
	const email = page.locator('#login-email-input');
	await expect(email).toBeVisible({ timeout: 15_000 });
	await email.fill(t.email);
	await page.getByRole('button', { name: /continue|next/i }).click();
	const password = page.locator('#login-password-input').first();
	await expect(password).toBeVisible({ timeout: 15_000 });
	await password.fill(t.password);
	await expect(page.locator('#login-otp-input').first()).not.toBeVisible();
	await page.locator('button[type="submit"]', { hasText: /log in|login/i }).click();
	await expectSignedInTimeline(page);
}

async function deleteAccountOnTimeline(page: Page, t: SignupTools): Promise<void> {
	await openDeleteAccount(page);
	const form = page.getByTestId('delete-account-container');
	await t.setToggleChecked(form.locator('input[type="checkbox"]').first(), true);
	await form.getByTestId('delete-button').click();
	const confirm = page.getByTestId('auth-modal');
	await expect(confirm).toBeVisible({ timeout: 15_000 });
	// The password is asked for again; that request sends the one-use code.
	const password = confirm.getByTestId('password-input');
	await expect(password).toBeVisible({ timeout: 10_000 });
	await password.fill(t.password);
	const requestedAt = new Date().toISOString();
	await confirm.getByTestId('auth-btn').click();
	const digits = confirm.getByTestId('auth-email-otp').locator('input[inputmode="numeric"]');
	await expect(digits).toBeVisible({ timeout: 30_000 });
	const code = await t.mailedCode(requestedAt);
	expect(code, 'Expected a 6-digit code for the deletion.').toBeTruthy();
	await digits.fill(code ?? '');
	await expectSignedOutTimeline(page, 60_000);
	t.log('Test account deleted.');
}

/** Sign-up with a gift card, a question, log out and in again, a second question, account deleted. */
async function giftCardAccountOnTimeline(page: Page, t: SignupTools): Promise<void> {
	const FIRST_PROMPT = 'Reply with just the word: PONG';
	const SECOND_PROMPT = 'Reply with just the word: PING';
	const signedUpAt = new Date().toISOString();
	await signUpOnTimeline(page, t);
	try {
		await expectSignedInTimeline(page, 120_000);
		expect(await readCreditsAboveZero(page), 'the gift card was redeemed by the sign-up').toBeGreaterThan(0);
		await closeTimelineSettings(page);
		t.log('Signup finalized with automatic gift card redemption.');
		await t.shoot(page, 'timeline-after-signup');

		const first = await sendAsNewCard(page, await writeQuestion(page, FIRST_PROMPT));
		await openConversation(page, first);
		expect(await readAnswer(page, 120_000)).not.toBe('');
		await t.shoot(page, 'first-chat-done');
		await backToTimeline(page);

		await openTimelineSettings(page);
		await page.getByTestId('tl-set-logout').click();
		await expectSignedOutTimeline(page, 60_000);
		t.log('Logged out successfully.');
		await t.shoot(page, 'logged-out');
		await logInOnTimeline(page, t);
		t.log('Re-login with password completed. No 2FA was requested.');

		await expect(page.locator(`[data-testid="tl-card"][data-card-id="${first}"]`).first()).toBeVisible({ timeout: 30_000 });
		await openConversation(page, first);
		await expect(page.getByTestId('tl-msg-user').first()).toContainText(FIRST_PROMPT, { timeout: 30_000 });
		expect(await readAnswer(page, 30_000), 'the answer is restored and readable').not.toBe('');
		await t.shoot(page, 'history-restored');
		await backToTimeline(page);

		const second = await sendAsNewCard(page, await writeQuestion(page, SECOND_PROMPT));
		await openConversation(page, second);
		expect(await readAnswer(page, 120_000)).not.toBe('');
		t.log('Second chat (post-relogin) completed successfully.');
		await t.shoot(page, 'second-chat-done');
	} catch (failure) {
		// The first failure is what the alert names. The account is deleted all the same, from a fresh start.
		try {
			await page.goto('/');
			await expectTimelineShell(page);
			if ((await page.locator('[data-phase="signedIn"]').count()) === 0) {
				await openTimelineLogin(page);
				await logInOnTimeline(page, t);
			}
			await deleteAccountOnTimeline(page, t);
		} catch (cleanup) {
			// These logs are public: no address and no password, also not inside the text of the error.
			const reason = String(cleanup).replaceAll(t.email, '<address>').replaceAll(t.password, '<password>');
			t.log(`The test account of the sign-up at ${signedUpAt} was NOT deleted: ${reason}`);
		}
		throw failure;
	}
	await backToTimeline(page);
	await deleteAccountOnTimeline(page, t);
}

export { whichLivePage, watchDisabledTimelineSend, guestAsksOnTimeline, giftCardAccountOnTimeline };
export { backToTimeline, openConversation, readAnswer, sendAsNewCard, writeQuestion };
