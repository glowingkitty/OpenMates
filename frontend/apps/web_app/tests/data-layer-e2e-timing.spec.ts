/* eslint-disable @typescript-eslint/no-require-imports -- Playwright CommonJS specs. */
/**
 * End-to-end timings for the Directus-to-Rust data layer comparison
 * (docs/plans/directus-removal-release). Engineering measurement, not a product
 * flow: each round opens a fresh browser context, logs in, sends one message
 * answered by a committed mock fixture (no model call, so the backend data path
 * dominates), reopens the chat from the sidebar, then deletes it.
 *
 * Submit the same source once with the default stack (Directus) and once with
 * `--data-layer rust`, several attempts each; the attached
 * data-layer-e2e-timing.json holds the raw samples per round.
 *
 * REQUIRED ENV VARS:
 * - OPENMATES_TEST_ACCOUNT_EMAIL / _PASSWORD / _OTP_KEY
 * - PLAYWRIGHT_TEST_BASE_URL
 * Optional: OPENMATES_DL_TIMING_ROUNDS (default 4). The runner does not see the
 * stack's data-layer mode, so results are matched to their CI job id.
 */
export {};

const { test, expect } = require('./helpers/cookie-audit');
const { createSignupLogger, getTestAccount } = require('./signup-flow-helpers');
const {
	deleteActiveChat,
	loginToTestAccount,
	sendMessage,
	setChatSidebarOpen,
	startNewChat,
	waitForAssistantResponse
} = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();
const ROUNDS = Math.max(1, Number.parseInt(process.env.OPENMATES_DL_TIMING_ROUNDS ?? '4', 10) || 4);
const MESSAGE = 'What is the capital of Germany? <<<TEST_MOCK:chat_flow_capital>>>';

function percentile(values: number[], p: number): number {
	const sorted = [...values].sort((a, b) => a - b);
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
	return sorted[index];
}

function summary(values: number[]): Record<string, number> {
	return {
		n: values.length,
		p50: percentile(values, 50),
		p95: percentile(values, 95),
		min: Math.min(...values),
		max: Math.max(...values)
	};
}

// contract-test: tooling

test('data layer end-to-end timings: login, send, reopen', async ({ browser }: { browser: any }, testInfo: any) => {
	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);
	test.setTimeout(ROUNDS * 240000 + 60000);
	const log = createSignupLogger('DATA_LAYER_E2E_TIMING');
	const samples: { login: number[]; sendToReply: number[]; openChat: number[] } = {
		login: [],
		sendToReply: [],
		openChat: []
	};

	for (let round = 0; round < ROUNDS; round++) {
		// playwright-determinism: allow - each round times a cold login, so it needs a fresh empty context; the login helper sets its own state
		const context = await browser.newContext();
		const page = await context.newPage();
		try {
			let started = Date.now();
			await loginToTestAccount(page, log, undefined, { rateLimitRetryCount: 3 });
			samples.login.push(Date.now() - started);

			await startNewChat(page, log);
			started = Date.now();
			await sendMessage(page, MESSAGE, log);
			await waitForAssistantResponse(page, 90000);
			samples.sendToReply.push(Date.now() - started);

			// Switch to a new chat, then reopen this one from the sidebar.
			await expect(page).toHaveURL(/chat-id=/, { timeout: 30000 });
			const chatId = page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1];
			expect(chatId).toBeTruthy();
			await startNewChat(page, log);
			await setChatSidebarOpen(page, true, log);
			const entry = page.locator(`[data-testid="chat-item-wrapper"][data-chat-id="${chatId}"]`);
			await expect(entry).toBeVisible({ timeout: 60000 });
			started = Date.now();
			await entry.click();
			await expect(page.getByTestId('message-assistant').first()).toBeVisible({ timeout: 90000 });
			samples.openChat.push(Date.now() - started);

			await deleteActiveChat(page, log);
			log(`round ${round + 1}/${ROUNDS} done`, {
				login: samples.login.at(-1),
				sendToReply: samples.sendToReply.at(-1),
				openChat: samples.openChat.at(-1)
			});
		} finally {
			await context.close();
		}
	}

	const result = {
		
		rounds: ROUNDS,
		samples,
		summary: {
			login: summary(samples.login),
			sendToReply: summary(samples.sendToReply),
			openChat: summary(samples.openChat)
		}
	};
	console.log(`DATA_LAYER_E2E_TIMING ${JSON.stringify(result)}`);
	await testInfo.attach('data-layer-e2e-timing.json', {
		body: JSON.stringify(result, null, 2),
		contentType: 'application/json'
	});
	expect(samples.login.length).toBe(ROUNDS);
});
