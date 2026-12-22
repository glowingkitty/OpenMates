// proof-video: not_required reason=visual_smoke_not_needed (the Playwright video and the named screenshots cover each state)
/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
export {};

/**
 * Real-inference Code Run in a chat (real_inference CI group: isolated stack, real
 * model on the lane's Anthropic-first default, real E2B sandbox).
 *
 * TASK-4933: the chat's "Run" card stayed "Processing…" after the reply finished and
 * the reply's quoted output showed as an empty "Code snippet" card. A first run and a
 * follow-up run must each close their card with the exit code and the real output,
 * and the reply must show that output.
 *
 * Specification: code-run.execution.stream-status-visible, code-run.e2b.upload-consent.
 * Run: ci_coordinator.py submit --mode e2e --spec real-inference-code-run-chat.spec.ts
 */

import type { Locator, Page, TestInfo } from '@playwright/test';

const { requireRealInference } = require('./helpers/real-inference-guard');
const { useRealInferenceDefaultModel } = require('./helpers/real-inference-release');
const { test, expect, attachConsoleListeners, attachNetworkListeners } = require('./console-monitor');
const { configureCloudSignupUiForCi, createSignupLogger, getTestAccount } = require('./signup-flow-helpers');
const { loginToTestAccount, waitForChatReady, startNewChat, sendMessage, deleteActiveChat } = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { expandActivity } = require('./helpers/assistant-activity');

requireRealInference('code run chat', process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'http://localhost:5173');
useRealInferenceDefaultModel(test);

const { email, password, otpKey } = getTestAccount();
const TURN_TIMEOUT = 180_000;

async function shot(page: Page, info: TestInfo, name: string, target?: Locator): Promise<void> {
	await info.attach(name, { body: await (target ?? page).screenshot(), contentType: 'image/png' });
}

async function allowUploadIfAsked(page: Page, output: string): Promise<void> {
	// The code skill asks once per account before code goes to E2B; a retry reuses the account.
	// The processing Run card shows before the question does, so only the question, its
	// answer or a reply that already holds the output ends the wait.
	const allow = page.getByTestId('e2b-consent-allow');
	const answered = page.getByTestId('e2b-consent-answered');
	const replied = page.getByTestId('message-assistant').filter({ hasText: output });
	await expect(allow.or(answered).or(replied).first()).toBeVisible({ timeout: 90_000 });
	if (await allow.isVisible()) await allow.click();
}

/** Wait for the newest reply to finish, open its activity row and check its Run card. */
async function expectFinishedTurn(page: Page, output: string): Promise<Locator> {
	const reply = page.getByTestId('message-assistant').last();
	await expect(reply).toContainText(output, { timeout: TURN_TIMEOUT });
	await expect(reply).toHaveAttribute('data-streaming', 'false', { timeout: TURN_TIMEOUT });
	// A finished reply folds its Run card into the collapsed activity row.
	await expandActivity(page);
	const card = reply.getByTestId('code-run-details').last();
	await expect(card).toHaveAttribute('data-run-status', 'finished', { timeout: 30_000 });
	await expect(card.getByTestId('code-run-command')).toContainText('python');
	await expect(card.getByTestId('code-run-result')).toContainText('exit 0');
	await expect(card.getByTestId('code-run-output')).toContainText(output);
	// No Run card of this reply is left processing, and a quoted output is never an empty card.
	await expect(reply.locator('[data-testid="code-run-details"][data-run-status="processing"]')).toHaveCount(0);
	for (const preview of await reply.getByTestId('embed-preview').all()) {
		await expect(preview).not.toHaveText(/^\s*$/);
	}
	return card;
}

test.beforeEach(async ({ page }: { page: Page }, info: TestInfo) => {
	skipWithoutCredentials(test, email, password, otpKey);
	attachConsoleListeners(page, info);
	attachNetworkListeners(page, info);
	await configureCloudSignupUiForCi(page);
});

// contract-test: direct surface=gui.web assertions=code-run.execution.stream-status-visible,code-run.e2b.upload-consent
test('a code run and a follow-up run each finish their Run card and show the output', async ({ page }: { page: Page }, info: TestInfo) => {
	test.setTimeout(600_000);
	const logStep = createSignupLogger('CODE_RUN_CHAT');
	await loginToTestAccount(page, logStep, async () => undefined);
	await waitForChatReady(page, logStep);
	await startNewChat(page, logStep, async () => undefined);
	try {
		await sendMessage(page, 'Use the code runner to run this Python code and tell me its output: print(sum(range(1, 101)))', logStep, async () => undefined);
		await allowUploadIfAsked(page, '5050');
		const first = await expectFinishedTurn(page, '5050');
		await expect(page.getByTestId('notification').filter({ hasText: 'Change saved offline' })).toHaveCount(0);
		await shot(page, info, '01-first-run-card', first);
		await shot(page, info, '02-first-run-reply', page.getByTestId('message-assistant').last());

		await sendMessage(page, 'Now run it again with the code runner for the numbers 1 to 1000 and tell me the output.', logStep, async () => undefined);
		const second = await expectFinishedTurn(page, '500500');
		// The model's history holds the closed first card: it must not take back 5050 as "still processing".
		await expect(page.getByTestId('message-assistant').last()).not.toContainText(/still\s+["“]?processing/i);
		await shot(page, info, '03-follow-up-run-card', second);
		await shot(page, info, '04-follow-up-reply', page.getByTestId('message-assistant').last());
	} finally {
		await deleteActiveChat(page, logStep).catch(() => undefined);
	}
});
