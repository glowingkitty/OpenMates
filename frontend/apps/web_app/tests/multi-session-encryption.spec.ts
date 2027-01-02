/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Multi-Session Encryption Test
 *
 * Tests that two browsers logged in as the same user can both:
 * - Send/receive messages without content decryption errors
 * - See the same chat content correctly decrypted via real-time sync
 * - Handle 4 sequential chats all working correctly across both sessions
 *
 * How it works:
 * 1. Session A and Session B both log in and stay on the timeline
 * 2. Session A creates a new chat and sends a message
 * 3. Session A waits for the AI response
 * 4. Session B gets the card of the new chat without a reload (real-time WebSocket sync)
 *    and opens it, as a real user on a second device would
 * 5. Session B asserts the messages are decrypted correctly
 * 6. Repeat for 4 chats total
 *
 * REQUIRED ENV VARS:
 * - OPENMATES_TEST_ACCOUNT_EMAIL
 * - OPENMATES_TEST_ACCOUNT_PASSWORD
 * - OPENMATES_TEST_ACCOUNT_OTP_KEY
 * - PLAYWRIGHT_TEST_BASE_URL
 */
export {};

const { test, expect } = require('./helpers/cookie-audit');
const { skipWithoutCredentials } = require('./helpers/env-guard');

const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	getTestAccount,
	withMockMarker,
	installE2EServerContentOverrideGate
} = require('./signup-flow-helpers');

const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { expectSignedInTimeline } = require('./helpers/timeline-signup');
const { backToTimeline, cardOf, deleteOpenChat, openConversation, readAnswer, sendAsNewCard, writeQuestion } = require('./helpers/timeline-chat');
const { assertChatKeyInvariants } = require('./helpers/chat-key-invariants');

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

// ─── Captured debug data ────────────────────────────────────────────────────

interface SessionLogs {
	consoleLogs: string[];
	decryptionErrors: string[];
}

function createSessionLogs(): SessionLogs {
	return { consoleLogs: [], decryptionErrors: [] };
}

/**
 * Attach console listeners to a page.
 * Decryption errors are captured separately for easy assertion.
 */
function attachListeners(page: any, label: string, logs: SessionLogs) {
	page.on('console', (msg: any) => {
		const ts = new Date().toISOString();
		const text = msg.text();
		const line = `[${ts}] [${label}] [${msg.type()}] ${text}`;
		logs.consoleLogs.push(line);

		// Flag any decryption-related errors — these are the core bugs we're hunting
		const isDecryptError =
			msg.type() === 'error' &&
			(text.toLowerCase().includes('decrypt') ||
				text.toLowerCase().includes('decryption') ||
				text.toLowerCase().includes('wrong chat key') ||
				text.toLowerCase().includes('crypto') ||
				text.toLowerCase().includes('operationerror') ||
				text.toLowerCase().includes('chat decryption failed'));

		if (isDecryptError) {
			logs.decryptionErrors.push(line);
			console.error(`[DECRYPTION ERROR CAPTURED] ${line}`);
		}
	});
}

// ─── Login helper ────────────────────────────────────────────────────────────

/**
 * Perform the full login flow via shared helper (includes OTP retry with clock-drift compensation).
 */
async function loginToApp(page: any, logFn: (msg: string) => void): Promise<void> {
	await loginToTestAccount(page, logFn);
	await expectSignedInTimeline(page);
	logFn('Signed in on the timeline.');
}

// ─── Ask in one session, open in the other ──────────────────────────────────

const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Asks a new question on the timeline, opens it and gives the id of its chat back. */
async function askAndOpen(page: any, question: string, logFn: (msg: string) => void): Promise<string> {
	const chatId = await sendAsNewCard(page, await writeQuestion(page, question));
	expect(chatId, 'the question has a regular chat id').toMatch(CHAT_ID);
	logFn(`Question sent, chat ID: ${chatId}`);
	await openConversation(page, chatId);
	return chatId;
}

/** The chat has to arrive by itself: this page is neither reloaded nor sent anywhere. */
async function openWhenItArrives(page: any, chatId: string, logFn: (msg: string) => void): Promise<void> {
	await expect(cardOf(page, chatId), 'the chat arrives in the other session').toBeVisible({ timeout: 60000 });
	logFn('The card arrived, opening it.');
	await openConversation(page, chatId);
}

/** Back from the conversation: to the picture it was opened from, if there is one, and then to the timeline. */
async function leaveChat(page: any): Promise<void> {
	const opened = page.getByTestId('tl-card-screen');
	await page.getByTestId('tl-back').click();
	await expect(opened.and(page.locator('[data-mode="chat"]')), 'the conversation closes').toHaveCount(0);
	if ((await opened.count()) > 0) await backToTimeline(page);
}

// ─── Assert messages visible without decryption errors ───────────────────────

/**
 * Asserts that:
 * 1. The assistant message exists and contains the expected text.
 * 2. No decryption error console.errors were captured for this session.
 * 3. No error states visible in the UI (e.g. "[decryption error]" placeholder text).
 */
async function assertChatDecryptedCorrectly(
	page: any,
	expectedAssistantText: string,
	sessionLabel: string,
	chatId: string,
	logs: SessionLogs,
	logFn: (msg: string) => void
): Promise<void> {
	logFn(`Asserting chat is decrypted correctly in ${sessionLabel}…`);

	// 1. The last assistant message should contain the expected text
	const assistantMsgs = page.getByTestId('tl-msg-assistant');
	await expect(assistantMsgs.last()).toContainText(expectedAssistantText, { timeout: 30000 });

	// 2. No console decryption errors should have been captured for this session
	const relevantDecryptionErrors = logs.decryptionErrors.filter((error) =>
		error.includes(chatId) ||
		!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(error)
	);
	if (relevantDecryptionErrors.length > 0) {
		const errSummary = relevantDecryptionErrors.join('\n');
		throw new Error(
			`[${sessionLabel}] Decryption errors detected while viewing chat:\n${errSummary}`
		);
	}

	// 3. No error states visible in the UI (e.g. "[decryption error]" placeholder text)
	const bodyText = await page.locator('body').innerText();
	const decryptionErrorPatterns = [
		/decryption error/i,
		/\[encrypted\]/i,
		/failed to decrypt/i,
		/content unavailable/i
	];
	for (const pattern of decryptionErrorPatterns) {
		if (pattern.test(bodyText)) {
			await page.screenshot({
				path: `artifacts/decrypt-error-${sessionLabel}.png`,
				fullPage: true
			});
			throw new Error(
				`[${sessionLabel}] Decryption error pattern "${pattern}" found in page body.`
			);
		}
	}

	logFn(`Chat decrypted correctly in ${sessionLabel} — no errors.`);
}

// ─── Main test ───────────────────────────────────────────────────────────────

// contract-test: supporting surface=gui.web assertions=auth.session.lifecycle,auth.session.isolation
test('multi-session encryption: two simultaneous sessions can send and read 4 chats without decryption errors', async ({ browser }: { browser: any }) => {
	test.slow();
	// 4 chats × ~60s AI response + login + sync time = budget 10 minutes
	test.setTimeout(600000);

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	const logA = createSignupLogger('MULTI_SESSION_A');
	const logB = createSignupLogger('MULTI_SESSION_B');
	const screenshotA = createStepScreenshotter(logA, { filenamePrefix: 'a' });
	const screenshotB = createStepScreenshotter(logB, { filenamePrefix: 'b' });

	await archiveExistingScreenshots(logA);

	const logsA = createSessionLogs();
	const logsB = createSessionLogs();

	// ── Open two independent browser contexts ────────────────────────────
	// Using a fresh browser launch to guarantee separate storage (separate IndexedDB,
	// separate in-memory master keys) — exactly what happens with two real browsers.
	// IMPORTANT: manually created contexts do NOT inherit playwright.config.ts baseURL,
	// so we must pass it explicitly so that page.goto('/...') resolves correctly.
	const baseURL = process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'https://app.dev.openmates.org';
	const contextA = await browser.newContext({ baseURL });
	const contextB = await browser.newContext({ baseURL });
	const pageA = await contextA.newPage();
	const pageB = await contextB.newPage();

	attachListeners(pageA, 'SESSION-A', logsA);
	attachListeners(pageB, 'SESSION-B', logsB);

	const chatIds: string[] = [];

	try {
		// ── Step 1: Log in both sessions ─────────────────────────────────
		await installE2EServerContentOverrideGate(pageA, 'multi-session-encryption-a');
		await installE2EServerContentOverrideGate(pageB, 'multi-session-encryption-b');
		logA('Logging in Session A…');
		logB('Logging in Session B…');

		await loginToApp(pageA, logA);
		await screenshotA(pageA, 'logged-in');

		// Wait until the TOTP window rolls over before logging in Session B.
		// TOTP codes are 30-second windows; reusing the same code in the same
		// window is rejected by the server.
		{
			const msInWindow = Date.now() % 30000;
			const msUntilNextWindow = 30000 - msInWindow + 500; // +500ms buffer
			logA(
				`Waiting ${Math.ceil(msUntilNextWindow / 1000)}s for new OTP window before Session B login…`
			);
			await pageA.waitForTimeout(msUntilNextWindow);
		}

		await loginToApp(pageB, logB);
		await screenshotB(pageB, 'logged-in');

		logA('Both sessions logged in successfully.');

        // Concurrent checks share browser cookies. They must leave both logical
        // sessions usable rather than interpreting a competing rotation as logout.
        const apiOrigin = process.env.PLAYWRIGHT_TEST_API_URL
            ?? baseURL.replace('://app.', '://api.');
        for (const sessionPage of [pageA, pageB]) {
            const checks = await sessionPage.evaluate(async (endpoint: string) => {
                const check = async () => {
                    const response = await fetch(endpoint, {
                        method: 'POST', credentials: 'include',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ session_id: crypto.randomUUID(), deviceSignals: {} }),
                    });
                    return { ok: response.ok, success: (await response.json()).success };
                };
                const overlapping = await Promise.all(Array.from({ length: 4 }, check));
                return [...overlapping, await check()];
            }, apiOrigin + '/v1/auth/session');
            for (const result of checks) {
                expect(result.ok).toBe(true);
                expect(result.success).toBe(true);
            }
        }

		// Allow both sessions to complete their initial sync (Phase 1/2/3).
		// Session B needs its WebSocket connection established so it can receive
		// real-time updates when Session A creates chats.
		logA('Waiting 10s for initial sync to complete on both sessions…');
		await pageA.waitForTimeout(10000);
		await screenshotA(pageA, 'after-sync');
		await screenshotB(pageB, 'after-sync');

		// ── Steps 2–5: 4 chat rounds ──────────────────────────────────────
		// Each round: Session A creates chat → waits for AI response →
		// Session B gets the chat by real-time sync → opens it →
		// both sessions verify messages are decrypted correctly.
		const chatScenarios = [
			{
				question: 'What is the capital of France?',
				fixtureId: 'hidden_chats_1',
				expectedAnswer: 'Paris'
			},
			{
				question: 'What is the speed of light?',
				fixtureId: 'hidden_chats_2',
				expectedAnswer: '299,792'
			},
			{
				question: 'What is photosynthesis?',
				fixtureId: 'hidden_chats_3',
				expectedAnswer: 'Photosynthesis'
			},
			{
				question: 'What is the boiling point of water?',
				fixtureId: 'hidden_chats_4',
				expectedAnswer: '100'
			}
		];

		for (let i = 0; i < chatScenarios.length; i++) {
			const { question, fixtureId, expectedAnswer } = chatScenarios[i];
			const chatNum = i + 1;

			logA(`\n===== CHAT ${chatNum}/4 =====`);
			logA(`Question: "${question}"`);

			// Reset error logs for this round so we only check errors per-chat
			logsA.decryptionErrors = [];
			logsB.decryptionErrors = [];

			// ── Session A: Start a new chat and send the message ──────────
			const chatId = await askAndOpen(pageA, withMockMarker(question, fixtureId), logA);
			chatIds.push(chatId);

			// ── Session A: Wait for AI response ──────────────────────────
			expect(await readAnswer(pageA, 60000)).toContain(expectedAnswer);
			logA('Assistant response visible in Session A.');

			await screenshotA(pageA, `chat${chatNum}-response-a`);

			// ── Session A: Assert no decryption errors ───────────────────
			await assertChatDecryptedCorrectly(
				pageA,
				expectedAnswer,
				`SESSION-A-chat${chatNum}`,
				chatId,
				logsA,
				logA
			);
			await assertChatKeyInvariants(pageA, chatId, `SESSION-A-chat${chatNum}`, logA);

			// ── Session B: the chat arrives by real-time sync ─────────────
			await openWhenItArrives(pageB, chatId, logB);
			await expect(pageB.getByTestId('tl-msg-user').first()).toContainText(question, { timeout: 30000 });
			await screenshotB(pageB, `chat${chatNum}-session-b-opened`);

			// ── Session B: Assert messages are decrypted correctly ─────────
			await assertChatDecryptedCorrectly(
				pageB,
				expectedAnswer,
				`SESSION-B-chat${chatNum}`,
				chatId,
				logsB,
				logB
			);
			await assertChatKeyInvariants(pageB, chatId, `SESSION-B-chat${chatNum}`, logB);

			await screenshotB(pageB, `chat${chatNum}-verified-b`);
			await leaveChat(pageA);
			await leaveChat(pageB);
			logA(`Chat ${chatNum} verified on both sessions — no decryption errors.`);
		}

		// ── Final summary ─────────────────────────────────────────────────
		logA(`\n=== ALL 4 CHATS VERIFIED SUCCESSFULLY ===`);
		logA(`No decryption errors detected in either session.`);
	} finally {
		// ── Cleanup: delete all test chats from Session A ─────────────────
		logA('Cleaning up test chats…');
		for (const chatId of chatIds) {
			try {
				if (await cardOf(pageA, chatId).isVisible()) {
					await openConversation(pageA, chatId);
					await deleteOpenChat(pageA, chatId);
				} else {
					logA(`Chat ${chatId} has no card here, nothing to delete.`);
				}
			} catch (err) {
				// Best-effort cleanup — don't fail the test on cleanup errors
				logA(`Warning: could not delete chat ${chatId}: ${err}`);
			}
		}

		await contextA.close();
		await contextB.close();
		await browser.close();
	}
});
