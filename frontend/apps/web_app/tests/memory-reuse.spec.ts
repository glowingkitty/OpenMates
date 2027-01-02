/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// proof-video: not_required reason=visual_smoke_not_needed (the Playwright video and attached screenshots cover each checkpoint)
/**
 * Assistant Memory reuse across chats, VITE_OPENMATES_RUST_CORE=1 build.
 *
 * Chat 1: the assistant saves a personal Memory "Career profile" (ask-first load mode).
 * Chat 2: a later question needs it, the server asks to load it, the permission dialog
 * names "Career profile", and after the user clicks include the answer uses the Memory
 * ("Example Retail GmbH"). The Memory is removed through Undo at the end.
 *
 * Mocked (E2E_USE_MOCKS): only the model's choice of which Memory to request and the
 * reply texts (fixtures memory_reuse_save and memory_reuse_load). The catalog sent by the
 * browser, the server request, the dialog, the approval and the continuation are real.
 * Without mocks (dev-only proof: scripts/memory_reuse_web_real_test.py) the model itself
 * decides to save and to request the Memory; the prompts then carry the fact to remember.
 *
 * The inclusion test saves a Memory with the default mode, changes it to Always ask,
 * and then checks hidden and explicitly mentioned turns. Replay probes the catalog
 * and mention envelope. The dev run pins the test model and records reply timings.
 */
import { randomUUID } from 'node:crypto';
import type { Page, TestInfo } from '@playwright/test';

const { expect, test } = require('./helpers/cookie-audit');
const { realInferenceModel } = require('./helpers/real-inference-model');
// Test model tier (owner, 21 Dec): backend/shared/testing/real_inference_models.json.
const MODEL = realInferenceModel('simple');
const { requireRealInference } = require('./helpers/real-inference-guard');
const {
  focusMessageEditor, loginToTestAccount, sendMessage, setChatSidebarOpen, startNewChat, waitForAssistantMessage
} = require('./helpers/chat-test-helpers');
const {
  createSignupLogger, createStepScreenshotter, getE2EDebugUrl, getTestAccount, withMockMarker
} = require('./signup-flow-helpers');

const MOCKED = Boolean(process.env.E2E_USE_MOCKS);
const TITLE = 'Career profile';
const SAVE_PROMPT = MOCKED
  ? 'Please remember my career profile for later.'
  : `Save a memory titled "${TITLE}" for my job applications: I work as a sales lead at Example Retail GmbH. Ask me before using it in later chats.`;
const LOAD_PROMPT = MOCKED
  ? 'Which employer should I mention in my cover letter?'
  : 'Which employer should I mention in my cover letter? Use my saved career profile memory.';
const FOLLOW_UP_PROMPT = 'Thanks. Also, what is the capital of Germany?';

const NOTICE ='[data-testid="context-entry-event"][data-kind="memory"][data-source="assistant"]';

/** Opens Settings > Memories and returns the private Memory rows with the given title. */
async function openMemoryRows(page: Page, title: string) {
  await page.getByTestId('profile-container').click();
  const menu = page.locator('[data-testid="settings-menu"].visible');
  await expect(menu).toBeVisible({ timeout: 10000 });
  await menu.getByRole('menuitem', { name: /^Memories$/i }).first().click();
  const editor = page.locator('[data-testid="memories-editor"][data-source="personal"]');
  await expect(editor).toBeVisible({ timeout: 20000 });
  return editor.getByTestId('memory-row').filter({ hasText: title });
}

test.describe('assistant memory reuse', () => {
  // contract-test: direct surface=gui.web assertions=app-memories.lifecycle.encrypted-crud
  test('a saved Memory is requested in a new chat, approved in the dialog and used in the answer', async ({ page }: { page: Page }, testInfo: any) => {
    test.setTimeout(300000);
    test.skip(!getTestAccount().email, 'Test account credentials required.');
    await page.setViewportSize({ width: 1280, height: 900 });
    const log = createSignupLogger('MEMORY_REUSE');
    const screenshot = createStepScreenshotter(log);

    await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
    await loginToTestAccount(page, log, screenshot);
    await setChatSidebarOpen(page, false, log);

    // A leftover Memory from an aborted run would make the dialog ambiguous: fail early.
    const leftovers = await openMemoryRows(page, TITLE);
    expect(await leftovers.count(), `Leftover "${TITLE}" Memory from an aborted run; delete it in Settings > Memories`).toBe(0);
    await page.getByTestId('icon-button-close').click();

    // Chat 1: the assistant saves the Memory.
    await startNewChat(page, log);
    await sendMessage(page, withMockMarker(SAVE_PROMPT, 'memory_reuse_save', 'fast'), log, screenshot, 'save-career-profile');
    await waitForAssistantMessage(page, { which: 'last', logCheckpoint: log });
    if (MOCKED) await expect(page.getByTestId('mate-message-content').last()).toContainText('Saved your career profile.', { timeout: 60000 });
    const saveChatId = await page.getByTestId('active-chat-container').getAttribute('data-current-chat-id');
    expect(saveChatId).toBeTruthy();
    const notice = page.locator(NOTICE);
    await expect(notice).toHaveCount(1, { timeout: 90000 });
    await expect(notice.getByTestId('context-entry-event-label')).toHaveText(`The assistant saved a memory: ${TITLE}`);
    await testInfo.attach('save-notice-career-profile', { body: await page.screenshot(), contentType: 'image/png' });
    await screenshot(page, 'career-profile-saved');

    // Chat 2: the server asks to load the Memory, nothing is answered before approval.
    await startNewChat(page, log);
    await sendMessage(page, withMockMarker(LOAD_PROMPT, 'memory_reuse_load', 'fast'), log, screenshot, 'ask-about-employer');
    const dialog = page.getByTestId('app-settings-memories-permission-dialog');
    await expect(dialog).toBeVisible({ timeout: 90000 });
    await expect(dialog.getByText(TITLE, { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('mate-message-content')).toHaveCount(0);
    await testInfo.attach('permission-dialog-names-career-profile', {
      body: await dialog.screenshot(), contentType: 'image/png'
    });

    // Approve: the continuation answers with the Memory's content.
    await dialog.getByTestId('btn-include').click();
    await expect(dialog).not.toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('mate-message-content').last()).toContainText('Example Retail GmbH', { timeout: 180000 });
    await expect(page.getByTestId('stop-processing-button')).not.toBeVisible({ timeout: 60000 });
    // The user message names each included Memory by its title, with its icon in a
    // round circle, never a raw id or a bare count.
    const includedPill = page.getByTestId('included-memory-pill');
    await expect(includedPill).toHaveCount(1, { timeout: 20000 });
    await expect(includedPill.getByTestId('included-memory-title')).toHaveText(TITLE);
    await expect(includedPill).not.toContainText('(1)');
    await expect(includedPill.getByTestId('included-memory-icon')).toHaveCSS('border-radius', '50%');
    await testInfo.attach('included-memory-pill-desktop', { body: await page.getByTestId('app-settings-memories-summary').screenshot(), contentType: 'image/png' });
    await testInfo.attach('answer-uses-career-profile', {
      body: await page.screenshot(), contentType: 'image/png'
    });

    // The chat goes on after the Memory continuation: a follow-up is accepted by the server and answered.
    const answers = await page.getByTestId('mate-message-content').count();
    await sendMessage(page, withMockMarker(FOLLOW_UP_PROMPT, 'chat_flow_capital', 'fast'), log, screenshot, 'follow-up-after-memory');
    await expect(page.getByTestId('mate-message-content')).toHaveCount(answers + 1, { timeout: 180000 });
    await testInfo.attach('follow-up-after-memory-answered', {
      body: await page.screenshot(), contentType: 'image/png'
    });

    // Cleanup: Undo the save notice in chat 1 so reruns start clean.
    await page.goto(getE2EDebugUrl(`/#chat-id=${encodeURIComponent(saveChatId as string)}`), { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('active-chat-container')).toHaveAttribute('data-current-chat-id', saveChatId as string, { timeout: 60000 });
    await expect(notice).toHaveCount(1, { timeout: 30000 });
    await notice.getByTestId('context-entry-event-undo').click();
    await expect(notice).toHaveAttribute('data-undone', 'true', { timeout: 20000 });
    await screenshot(page, 'career-profile-removed');
  });
});

async function sendInclusionPrompt(page: Page, message: string, fixture = 'memory_reuse_mode_probe', memoryTitle?: string): Promise<number> {
	const editor = page.getByTestId('message-editor');
	await focusMessageEditor(editor);
	const dropdown = page.getByTestId('mention-dropdown');
	if (!MOCKED) {
		await page.keyboard.insertText(`@${MODEL.query}`);
		await expect(dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL.generatedBy }).first()).toBeVisible({
			timeout: 10_000
		});
		await page.keyboard.press('Tab');
		await expect(dropdown).toBeHidden({ timeout: 5_000 });
	}
	if (memoryTitle) {
		await page.keyboard.insertText(` @${memoryTitle}`);
		await dropdown.getByText(memoryTitle, { exact: true }).click({ timeout: 15_000 });
		await expect(dropdown).toBeHidden({ timeout: 5_000 });
	}
	const submittedAt = performance.now();
	await sendMessage(page, withMockMarker(` ${message}`, fixture, 'fast'), undefined, undefined, 'memory-inclusion', {
		preserveExistingContent: !MOCKED || !!memoryTitle,
		waitUntil: 'visible',
	});
	return submittedAt;
}

/** Open an existing private Memory through the same Settings menu used by customers. */
async function openMemorySettings(page: Page, memoryTitle: string): Promise<void> {
	await (await openMemoryRows(page, memoryTitle)).click();
	await expect(page.getByTestId('rule-title')).toHaveValue(memoryTitle);
}

// contract-test: direct surface=gui.web assertions=app-memories.load-modes,app-memories.conversation.explicit-approval,app-memories.assistant.direct-write
test('uses a default Memory automatically, requests approval for Always ask, and requires a mention for the hidden mode', async ({ page, baseURL }: { page: Page; baseURL?: string }, testInfo: TestInfo) => {
	test.setTimeout(MOCKED ? 240_000 : 600_000);
	if (!MOCKED) {
		if (!baseURL) throw new Error('Memory inclusion needs the Playwright base URL.');
		requireRealInference('Memory inclusion', baseURL);
	}
	if (!getTestAccount().email) throw new Error('Memory inclusion needs the isolated test account.');
	await page.setViewportSize({ width: 1280, height: 900 });
	const log = createSignupLogger('REAL_MEMORY_INCLUSION');
	const screenshot = createStepScreenshotter(log);
	await loginToTestAccount(page, log, screenshot);
	await setChatSidebarOpen(page, false, log);

	// The unusual phrase can only reach a fresh chat through the saved Memory.
	const marker = randomUUID().slice(0, 8);
	const title = MOCKED ? 'LanternCallSign' : `LanternCallSign${marker}`;
	const callSign = MOCKED ? 'copper-kestrel-lantern' : `copper-kestrel-${marker}`;
	const question = 'What is my Lantern Workshop call sign? Reply with the saved call sign only. If it is unavailable in this chat, reply UNKNOWN.';
	const dialog = page.getByTestId('app-settings-memories-permission-dialog');
	const mode = page.getByTestId('memory-load-mode');
	const editor = page.getByTestId('memories-editor');
	const closeSettings = page.getByTestId('icon-button-close');
	const pill = page.getByTestId('included-memory-pill').filter({ hasText: title });
	const notice = page.locator(NOTICE);

	if (MOCKED && testInfo.retry > 0) {
		const leftovers = await openMemoryRows(page, title);
		for (let count = await leftovers.count(); count > 0; count--) {
			await leftovers.first().click();
			await expect(page.getByTestId('rule-title')).toHaveValue(title);
			await page.getByTestId('memory-delete').click();
			await expect(leftovers).toHaveCount(count - 1);
		}
		await closeSettings.click();
	}

	async function waitForReply(expected: string): Promise<number> {
		const assistant = page.getByTestId('message-assistant').last();
		await expect(assistant.getByTestId('mate-message-content')).toContainText(expected, { timeout: 180_000 });
		const replyAt = performance.now();
		if (!MOCKED) await expect(assistant.getByTestId('generated-by')).toContainText(MODEL.generatedBy, { timeout: 60_000 });
		await expect(assistant).toHaveAttribute('data-streaming', 'false', { timeout: 60_000 });
		return replyAt;
	}

	async function saveMode(value: 'ask_first' | 'mention_only'): Promise<void> {
		await mode.selectOption(value);
		await page.getByTestId('rule-save').click();
		await expect(editor).toHaveAttribute('data-page', 'list');
		await closeSettings.click();
	}

	await startNewChat(page, log);
	await sendInclusionPrompt(page, `Please save a personal Memory with the exact title "${title}" for my Lantern Workshop. The Lantern Workshop call sign is ${callSign}. Use this memory when I ask about the Lantern Workshop call sign.`, "memory_reuse_default");
	await expect(notice.getByTestId('context-entry-event-label')).toContainText(title, { timeout: 180_000 });
	if (!MOCKED) await expect(page.getByTestId('message-assistant').last().getByTestId('generated-by')).toContainText(MODEL.generatedBy, { timeout: 90_000 });
	await expect(page.getByTestId('stop-processing-button')).toBeHidden({ timeout: 90_000 });

	await startNewChat(page, log);
	const autoSent = await sendInclusionPrompt(page, question);
	const autoReply = await waitForReply(callSign);
	await expect(dialog).toHaveCount(0);
	await expect(pill).toBeVisible({ timeout: 30_000 });
	await testInfo.attach('01-automatic-memory-use', { body: await page.screenshot(), contentType: 'image/png' });

	// The chip opens the actual encrypted document, where both opt-outs and Delete are available.
	await pill.click();
	await expect(page.getByTestId('rule-title')).toHaveValue(title);
	await expect(mode).toHaveValue('auto_include');
	await saveMode('ask_first');

	await startNewChat(page, log);
	const askSent = await sendInclusionPrompt(page, question);
	await expect(dialog.getByText(title, { exact: true })).toBeVisible({ timeout: 90_000 });
	const askShown = performance.now();
	await expect(page.getByTestId('mate-message-content')).toHaveCount(0);
	await testInfo.attach('02-memory-awaiting-approval', { body: await page.screenshot(), contentType: 'image/png' });
	const askApproved = performance.now();
	await dialog.getByTestId('btn-include').click();
	const askReply = await waitForReply(callSign);
	await expect(pill).toBeVisible({ timeout: 30_000 });

	const timings = {
		model: MOCKED ? 'Fixture replay' : MODEL.displayName,
		automaticSubmitToReplyMs: Math.round(autoReply - autoSent),
		askSubmitToReplyMs: Math.round(askReply - askSent),
		askSubmitToPromptMs: Math.round(askShown - askSent),
		askWaitForApprovalMs: Math.round(askApproved - askShown),
		askApprovalToReplyMs: Math.round(askReply - askApproved),
		observedDifferenceMs: Math.round((askReply - askSent) - (autoReply - autoSent))
	};
	log('Memory inclusion latency', timings);
	await testInfo.attach('memory-inclusion-latency', { body: JSON.stringify(timings), contentType: 'application/json' });

	await pill.click();
	await expect(mode).toHaveValue('ask_first');
	await saveMode('mention_only');

	await startNewChat(page, log);
	await sendInclusionPrompt(page, question);
	await waitForReply('UNKNOWN');
	await expect(page.getByTestId('mate-message-content').last()).not.toContainText(callSign);
	await expect(dialog).toHaveCount(0);
	await expect(pill).toHaveCount(0);
	await testInfo.attach('03-hidden-memory-without-mention', { body: await page.screenshot(), contentType: 'image/png' });

	await startNewChat(page, log);
	await sendInclusionPrompt(page, question, 'memory_reuse_mode_probe', title);
	await waitForReply(callSign);
	await expect(dialog).toHaveCount(0);
	await testInfo.attach('04-hidden-memory-explicitly-mentioned', { body: await page.screenshot(), contentType: 'image/png' });

	await openMemorySettings(page, title);
	await expect(mode).toHaveValue('mention_only');
	await page.getByTestId('memory-delete').click();
	await expect(editor).toHaveAttribute('data-page', 'list');
	await expect(page.getByTestId('memory-row').filter({ hasText: title })).toHaveCount(0);
	await closeSettings.click();
});
