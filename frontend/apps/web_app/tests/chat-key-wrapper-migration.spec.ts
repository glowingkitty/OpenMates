/* eslint-disable @typescript-eslint/no-require-imports */
// @privacy-promise: client-side-chat-encryption
/**
 * Chat key-wrapper migration regression.
 *
 * Uses an existing E2E test account and a seeded or pre-existing chat to prove
 * chat decryptability survives wrapper migration without user-visible migration UI.
 * Run only through the repo test dispatcher after deploy:
 * python3 scripts/tests.py run --spec chat-key-wrapper-migration.spec.ts
 */
export {};

const { test, expect } = require('./helpers/cookie-audit');
const { getTestAccount, installE2EServerContentOverrideGate, withMockMarker } = require('./signup-flow-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { expectSignedInTimeline } = require('./helpers/timeline-signup');

const DEFAULT_EXPECTED_TEXT = '2 Day Weather Forecast Berlin';
const SEEDED_CHAT_ID = process.env.OPENMATES_CHAT_WRAPPER_SEEDED_CHAT_ID?.trim() || '';
const EXPLICIT_EXPECTED_TEXT = process.env.OPENMATES_CHAT_WRAPPER_EXPECT_TEXT?.trim() || '';
const EXPECTED_TEXT = EXPLICIT_EXPECTED_TEXT || DEFAULT_EXPECTED_TEXT;
const MIGRATION_COPY = /migration|migrate|upgrade encryption|repair key/i;
const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

type ResolvedChat = { chatId: string; expectedText: string; expectedSurface: 'header' | 'transcript' };

function isRegularChatId(value: string): boolean {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

const cardsOf = (page: any) => page.locator('[data-testid="tl-card"][data-card-id]');

const cardIds = (page: any): Promise<string[]> =>
	cardsOf(page).evaluateAll((cards: Element[]) => cards.map((card) => card.getAttribute('data-card-id') || ''));

/** A question of this test, answered and kept as a card on the timeline. */
async function createSeededChat(page: any): Promise<ResolvedChat> {
	const seedMessage = `${DEFAULT_EXPECTED_TEXT} key wrapper smoke`;
	const before = await cardIds(page);
	const field = page.getByTestId('tl-field');
	if (!(await field.isVisible())) await page.getByTestId('tl-type').click({ timeout: 60000 });
	await expect(field).toBeFocused();
	await page.keyboard.insertText(withMockMarker(seedMessage, 'chat_flow_capital', 'fast'));
	await page.getByTestId('tl-send').click();

	let chatId = '';
	await expect
		.poll(async () => {
			chatId = (await cardIds(page)).find((id) => !before.includes(id) && isRegularChatId(id)) || '';
			return chatId;
		}, { message: 'the seed question has a card with a regular chat id', timeout: 60000 })
		.not.toBe('');
	await expect(page.locator(`[data-testid="tl-card"][data-card-id="${chatId}"]`).first()).toHaveAttribute('data-state', 'done', { timeout: 90000 });
	return { chatId, expectedText: seedMessage, expectedSurface: 'transcript' };
}

async function resolveSeededChat(page: any): Promise<ResolvedChat> {
	if (SEEDED_CHAT_ID) return { chatId: SEEDED_CHAT_ID, expectedText: EXPECTED_TEXT, expectedSurface: 'header' };
	await page.goto('/?day=day');
	await expectSignedInTimeline(page);

	const preferred = cardsOf(page).filter({ hasText: EXPECTED_TEXT }).first();
	const found = await preferred.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
	if (found) {
		const chatId = (await preferred.getAttribute('data-card-id')) || '';
		if (isRegularChatId(chatId)) return { chatId, expectedText: EXPECTED_TEXT, expectedSurface: 'header' };
	}
	if (EXPLICIT_EXPECTED_TEXT) {
		throw new Error(`No seeded chat matching "${EXPECTED_TEXT}" was found for this test account.`);
	}
	return createSeededChat(page);
}

// contract-test: supporting surface=gui.web assertions=chats.persistence.client-encrypted
test('existing seeded chat decrypts after chat key wrapper migration', async ({ page }: { page: any }) => {
	test.setTimeout(180000);
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
	test.skip(!EXPECTED_TEXT, 'Missing expected text for key-wrapper regression.');

	await page.setViewportSize({ width: 1440, height: 900 });
	await installE2EServerContentOverrideGate(page, 'chat-key-wrapper-seed');
	await loginToTestAccount(page, (message: string) => console.log(`[CHAT_KEY_WRAPPER] ${message}`));
	const { chatId, expectedText, expectedSurface } = await resolveSeededChat(page);

	// A full page load: the chat key has to come out of its stored wrapper again.
	await page.goto(`/?card=${chatId}&mode=chat`, { waitUntil: 'domcontentloaded' });
	await expect(page.getByTestId('tl-card-screen')).toHaveAttribute('data-card-id', chatId, { timeout: 60000 });
	if (expectedSurface === 'header') {
		await expect(page.getByTestId('tl-card-title').filter({ hasText: expectedText })).toBeVisible({ timeout: 60000 });
	} else {
		await expect(page.getByTestId('tl-msg-user').filter({ hasText: expectedText })).toBeVisible({ timeout: 60000 });
	}
	await expect(page.getByTestId('tl-msg-assistant').first(), 'the answer can be read too').not.toBeEmpty({ timeout: 60000 });
	await expect(page.getByText(MIGRATION_COPY)).toHaveCount(0);
});
