/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// playwright-account: required reason=real_ai_personal_dev_only
/**
 * Promo recording of agentic coding in a cloud Project (real inference, dev only, no mocks).
 *
 * One continuous 1080p laptop flow paced for a viewer: a developer asks OpenMates for a small trip
 * expense splitter (Vite + TypeScript with unit tests), OpenMates creates a hosted Project and writes
 * the code, then installs, runs the unit tests and the build and commits; the app runs in the live
 * preview; a follow-up asks it to read the code, plan and add a feature across logic, UI and tests,
 * rerun the checks and commit; the preview shows the change and the Project Timeline shows both
 * commits. Prompts are typed visibly. The spec writes `promo-scenes.json` (scene start/end in ms
 * since the page opened) so the raw video can be cut to a 60-120 s promo without re-running.
 *
 * Run through scripts/agentic_coding_promo_web_real_test.py; never in CI.
 */
export {};

import type { Locator, Page } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const {
	focusMessageEditor, loginToTestAccount, allowE2bUpload, startNewChat, waitForAssistantMessage, deleteActiveChat,
} = require('./helpers/chat-test-helpers');
const { skipIfFeaturesDisabled } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { waitForContextSyncComplete } = require('./helpers/chat-hydration');
const { createVideoProofRuntime, defineVideoProof } = require('./helpers/video-proof');

const proofContract = defineVideoProof({
	id: 'agentic-coding-promo-web-real',
	title: 'Promo: OpenMates as a coding agent in a cloud Project (write, test, build, preview, commit, follow-up)',
	surface: 'web',
	devices: ['web-laptop'],
	domain: 'app.dev.openmates.org',
	transcript: [
		{ id: 'code', text: 'OpenMates creates a Project and writes the app, its logic module and unit tests.', checkpoint: 'promo-code', devices: ['web-laptop'] },
		{ id: 'checks', text: 'It installs, runs the unit tests and the build, then commits.', checkpoint: 'promo-checks', devices: ['web-laptop'] },
		{ id: 'preview', text: 'The app runs in the live preview.', checkpoint: 'promo-preview', devices: ['web-laptop'] },
		{ id: 'follow-up', text: 'A follow-up: it reads the code, plans and changes logic, UI and tests, reruns the checks and commits.', checkpoint: 'promo-follow-up', devices: ['web-laptop'] },
		{ id: 'preview-2', text: 'The preview shows the new feature.', checkpoint: 'promo-preview-2', devices: ['web-laptop'] },
		{ id: 'history', text: 'The Project Timeline shows both commits.', checkpoint: 'promo-history', devices: ['web-laptop'] },
	],
	assertions: [
		{ id: 'promo.code_files', checkpoint: 'promo-code', visual: 'Several code file cards, package.json among them, in the first reply.', devices: ['web-laptop'] },
		{ id: 'promo.checks', checkpoint: 'promo-checks', visual: 'Command cards for install, tests and build; the reply names a 7-character commit id.', devices: ['web-laptop'] },
		{ id: 'promo.preview', checkpoint: 'promo-preview', visual: 'The expense splitter renders in the preview frame.', devices: ['web-laptop'] },
		{ id: 'promo.follow_up', checkpoint: 'promo-follow-up', visual: 'Edited code cards and a second commit id in the follow-up reply.', devices: ['web-laptop'] },
		{ id: 'promo.history', checkpoint: 'promo-history', visual: 'At least two commits in the Project Timeline.', devices: ['web-laptop'] },
	],
	tutorial: { readingWordsPerSecond: 2.5, minimumHoldMs: 1800, maximumHoldMs: 5000 },
});

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
const API_BASE_URL = BASE_URL.replace('://app.', '://api.');
const TURN_TIMEOUT = 900_000;
/**
 * Model order (owner, 30 Nov): Gemini by default; Mercury 3 when Gemini is capped
 * (OPENMATES_PROOF_PROMO_MODEL_QUERY=mercury-3 OPENMATES_PROOF_PROMO_MODEL_NAME="Mercury 3"); then another
 * cheap model. Never a Claude model for this proof.
 * The OPENMATES_PROOF_ prefix is what the proof harness passes into the E2B sandbox.
 */
const MODEL_QUERY = process.env.OPENMATES_PROOF_PROMO_MODEL_QUERY || 'gemini-3.8-flash';
const MODEL_NAME = process.env.OPENMATES_PROOF_PROMO_MODEL_NAME || 'Gemini 3.8 Flash';
if (/claude/i.test(`${MODEL_QUERY} ${MODEL_NAME}`)) throw new Error('Proofs never run on a Claude model (owner, 30 Nov)');
/** The models that answered, in order, written to promo-models.json for the storyboard. */
const answeredBy: string[] = [];
const SIZE = { width: 1920, height: 1080 };
/** Typing speed of the visible prompts (ms per key): readable, but a long prompt still takes < 8 s. */
const TYPE_DELAY_MS = 14;

const PROMPT_BUILD = 'Build a small trip expense splitter web app: I add the people on the trip and each expense '
	+ 'with who paid it, and it shows every balance and the fewest payments to settle up. Use Vite with plain '
	+ 'TypeScript, keep the splitting logic in its own module, and add Vitest unit tests for it. '
	+ 'Just write the files for now, I will ask you to run things next.';
const PROMPT_CHECKS = 'Install the dependencies, run the unit tests and the production build, '
	+ 'and commit when everything passes. Tell me what you ran and the results.';
// No personal names (a name in the prompt becomes a privacy placeholder) and whole-file writes: on
// run 3 (a39c04e) the model's diff fences for existing Project files were refused as invalid_patch.
// Edit and checks are two turns, like the first build: on run 6 one turn doing both (plan, rewrite four
// files, install, test, build, commit) ended at the orchestration budget before its commit.
const PROMPT_FOLLOW_UP = 'Read the code first and give me a short plan, then add expense categories: each expense gets '
	+ 'a category (food, transport, lodging or other) and the app shows a total per category. Update the '
	+ 'splitting logic, the form and the unit tests and write each changed file in full. '
	+ 'Do not run anything yet.';
const PROMPT_FOLLOW_UP_CHECKS = 'Now run the unit tests and the build again and commit when they pass.';

const ownedChatIds = new Set<string>();
let ownedProjectId = '';
const scenes: { scene: string; startMs: number; endMs?: number }[] = [];
let pageOpenedAt = 0;

function requireDirectDevRealInference(): void {
	const harnessRun = process.env.OPENMATES_PROOF_REAL_DEV === '1';
	if (process.env.GITHUB_ACTIONS || process.env.OPENMATES_CI_ISOLATED === '1' || (process.env.CI && !harnessRun)) {
		throw new Error('Real-inference promo recording is dev-only and must never run in CI.');
	}
	if (process.env.E2E_USE_MOCKS || process.env.E2E_USE_LIVE_MOCKS) {
		throw new Error('This recording requires real inference; mock replay must be disabled.');
	}
	if (!new URL(BASE_URL).hostname.includes('.dev.')) throw new Error('This recording may target only the dev web host.');
}

/** Marks the start of a scene (and ends the previous one) on the video's clock. */
function scene(name: string): void {
	const now = Date.now() - pageOpenedAt;
	const open = scenes[scenes.length - 1];
	if (open && open.endMs === undefined) open.endMs = now;
	scenes.push({ scene: name, startMs: now });
}

async function shot(page: Page, testInfo: any, name: string): Promise<void> {
	await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

/** A short pause so a viewer can read what just appeared; part of the promo pacing, not a wait for state. */
async function hold(page: Page, ms = 2_500): Promise<void> {
	// playwright-determinism: allow promo pacing pause for the viewer, not a state wait
	await page.waitForTimeout(ms);
}

function lastAssistant(page: Page): Locator {
	return page.getByTestId('message-assistant').last();
}

/** The dev "software update" notice is test chrome for a promo: close it whenever it shows. */
async function hideDevNotices(page: Page): Promise<void> {
	// playwright-determinism: allow the dev update notice has no own test id; same locator as the cloud Project proof
	const notice = page.getByTestId('notification').and(page.locator('.notification-software-update'));
	await page.addLocatorHandler(notice, async (shown) => { await shown.getByTestId('notification-dismiss').click(); });
}

async function recordOwnedChat(page: Page): Promise<string> {
	await expect.poll(() => page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1] ?? '', { timeout: 30_000 }).not.toBe('');
	const id = page.url().match(/chat-id=([a-zA-Z0-9-]+)/)?.[1] ?? '';
	ownedChatIds.add(id);
	return id;
}

/** Types the prompt visibly, adds the pinned model (when set) as a real mention and sends it. */
async function typeAndSend(page: Page, prompt: string): Promise<void> {
	const before = await page.getByTestId('message-user').count();
	await focusMessageEditor(page.getByTestId('message-editor'));
	await page.keyboard.press('End');
	await page.keyboard.type(prompt, { delay: TYPE_DELAY_MS });
	if (MODEL_QUERY) {
		await page.keyboard.insertText(` @${MODEL_QUERY}`);
		const dropdown = page.getByTestId('mention-dropdown');
		await expect(dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL_NAME }).first()).toBeVisible({ timeout: 10_000 });
		await page.keyboard.press('Tab');
		await expect(dropdown).not.toBeVisible({ timeout: 3_000 });
	}
	await hold(page, 1_200);
	await page.getByTestId('message-field').getByTestId('composer-send-button').click();
	await expect(page.getByTestId('message-user')).toHaveCount(before + 1, { timeout: 30_000 });
	await recordOwnedChat(page);
}

async function approvePending(page: Page): Promise<void> {
	const writes = page.locator('[data-testid="project-file-approval-card"][data-status="pending"]');
	while (await writes.count() > 0) {
		await writes.last().getByTestId('project-file-approve').click();
		// playwright-determinism: allow gives the approved file job a moment before the next approval poll
		await page.waitForTimeout(1_000);
	}
}

async function hasAnswerText(page: Page): Promise<boolean> {
	const text = (await lastAssistant(page).innerText()).replace(/Activated '[^']*'/g, '').replace(/generated by[^\n]*/gi, '');
	return text.replace(/\s+/g, ' ').trim().length > 40;
}

/** The turn is over when it has answer text and no stop button or typing indicator shows for 8 s. */
async function waitForTurn(page: Page): Promise<void> {
	await waitForAssistantMessage(page, { timeout: TURN_TIMEOUT });
	const busy = page.locator('[data-testid="stop-processing-button"]:visible, [data-testid="typing-indicator"]:visible');
	let idleSince = 0;
	await expect.poll(async () => {
		await approvePending(page);
		if (await busy.count() > 0 || !(await hasAnswerText(page))) { idleSince = 0; return false; }
		idleSince ||= Date.now();
		return Date.now() - idleSince >= 8_000;
	}, { timeout: TURN_TIMEOUT, intervals: [2_000] }).toBe(true);
	const generatedBy = lastAssistant(page).getByTestId('generated-by');
	await expect(generatedBy).toBeVisible({ timeout: 120_000 });
	if (MODEL_NAME) await expect(generatedBy).toContainText(MODEL_NAME);
	answeredBy.push((await generatedBy.innerText()).replace(/\s+/g, ' ').trim());
}

/** Slowly scrolls the last reply into view top to bottom so the viewer sees its cards. */
async function tourReply(page: Page): Promise<void> {
	const reply = lastAssistant(page);
	await reply.evaluate((el: Element) => el.scrollIntoView({ block: 'start' }));
	await hold(page, 2_000);
	const height = await reply.evaluate((el: Element) => el.getBoundingClientRect().height);
	for (let y = 0; y < height; y += 320) {
		await page.mouse.wheel(0, 320);
		// playwright-determinism: allow scroll pacing for the viewer
		await page.waitForTimeout(700);
	}
	await hold(page, 1_500);
}

function codeCards(reply: Locator): Locator {
	return reply.locator('[data-testid="embed-preview"][data-app-id="code"][data-skill-id="code"]');
}

function commandText(text: string): string {
	return text.replace(/\s+/g, ' ');
}

/** Reloads the app chat, opens its newest Project application card and starts the live preview. */
async function showPreview(page: Page, chatId: string, testInfo: any, name: string): Promise<Locator> {
	await page.goto(`${BASE_URL}/#chat-id=${encodeURIComponent(chatId)}`, { waitUntil: 'domcontentloaded' });
	await waitForContextSyncComplete(page, testInfo);
	const app = page.locator('[data-testid="embed-preview"][data-skill-id="application"]'
		+ ':has([data-testid="application-preview-project-folder"])').last();
	await expect(app, 'Project application card for the preview').toBeVisible({ timeout: 120_000 });
	await app.evaluate((el: Element) => el.scrollIntoView({ block: 'center' }));
	await hold(page, 1_500);
	await app.getByTestId('result-preview-expand').click();
	const start = page.getByTestId('application-start-preview');
	const frame = page.getByTestId('application-preview-iframe');
	await expect(start.or(frame).first(), 'application fullscreen').toBeVisible({ timeout: 30_000 });
	if (await start.isVisible() && await start.isEnabled()) await start.click();
	await expect(frame, 'running application preview').toBeVisible({ timeout: 240_000 });
	const body = page.frameLocator('[data-testid="application-preview-iframe"]').locator('body');
	await expect(body, 'the expense splitter in the preview').toContainText(/expense|split|settle/i, { timeout: 90_000 });
	await expect(body, 'no dev-server host block').not.toContainText('Blocked request');
	await hold(page, 4_000);
	await shot(page, testInfo, name);
	return body;
}

async function closePreview(page: Page): Promise<void> {
	const stop = page.getByTestId('application-stop-preview');
	if (await stop.isVisible() && await stop.isEnabled()) await stop.click();
	await page.keyboard.press('Escape');
}

async function recordOwnedProject(page: Page, chatId: string): Promise<void> {
	ownedProjectId = await page.evaluate(async ({ apiBaseUrl, id }) => {
		const response = await fetch(`${apiBaseUrl}/v1/projects/focus/current?chat_id=${encodeURIComponent(id)}`, { credentials: 'include' });
		if (!response.ok) return '';
		const body = await response.json() as { focus?: { project_id?: string } | null };
		return body.focus?.project_id ?? '';
	}, { apiBaseUrl: API_BASE_URL, id: chatId });
}

/** Deletes exactly the chat and Project this run created, also after a failed run. */
async function deleteOwnedData(page: Page): Promise<string[]> {
	const failures: string[] = [];
	for (const chatId of ownedChatIds) {
		await page.goto(`${BASE_URL}/#chat-id=${chatId}`, { waitUntil: 'domcontentloaded' });
		const item = page.locator(`[data-testid="chat-item-wrapper"][data-chat-id="${chatId}"]`);
		if (!(await item.isVisible({ timeout: 15_000 }).catch(() => false))) continue;
		await deleteActiveChat(page);
		if (await item.isVisible({ timeout: 2_000 }).catch(() => false)) failures.push(`chat ${chatId}`);
	}
	if (ownedProjectId) {
		await page.goto(`${BASE_URL}/projects/${encodeURIComponent(ownedProjectId)}`, { waitUntil: 'domcontentloaded' });
		if (await page.getByTestId('project-workspace-header').isVisible({ timeout: 30_000 }).catch(() => false)) {
			const deleted = page.waitForResponse((response) => response.request().method() === 'DELETE'
				&& new URL(response.url()).pathname === `/v1/projects/${ownedProjectId}`, { timeout: 30_000 });
			page.once('dialog', (dialog) => { void dialog.accept(); });
			await page.getByTestId('project-more-button').click();
			await page.getByTestId('project-delete-button').click();
			await deleted.catch(() => failures.push(`project ${ownedProjectId}`));
		}
	}
	return failures;
}

// Video size forces its own worker, so these options are file-level (Playwright refuses them in a describe).
test.use({ viewport: SIZE, video: { mode: 'on', size: SIZE }, colorScheme: 'light', actionTimeout: 60_000, navigationTimeout: 60_000 });

test.describe('Promo: agentic coding in a cloud Project (real inference, dev only)', () => {
	test.describe.configure({ mode: 'serial', retries: 0 });
	test.beforeAll(() => { requireDirectDevRealInference(); });

	test.afterAll(async ({ browser }: { browser: any }) => {
		if (!ownedChatIds.size && !ownedProjectId) return;
		// playwright-determinism: allow cleanup context after the recorded test; login helper sets its own state
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		try {
			const page = await context.newPage();
			await hideDevNotices(page);
			await loginToTestAccount(page);
			const failures = await deleteOwnedData(page);
			expect(failures, 'chat and Project of this run that could not be deleted').toEqual([]);
		} finally {
			await context.close();
		}
	});

	// contract-test: direct surface=gui.web assertions=projects.files.hosted-ciphertext-commit,code-run.cloud.commands,code-run.commands.files-through-file-tools
	test('laptop 1080p: build, test, preview, commit and a follow-up change', async ({ page }: { page: Page }, testInfo: any) => {
		test.setTimeout(3_600_000);
		test.skip(!getTestAccount().email, 'Test account credentials required.');
		pageOpenedAt = Date.now();
		const proof = createVideoProofRuntime(proofContract, {
			device: 'web-laptop', attach: testInfo.attach.bind(testInfo), captureFrame: () => page.screenshot({ type: 'png' }),
		});
		try {
			await skipIfFeaturesDisabled(test, page, ['platform:projects']);
			await hideDevNotices(page);
			scene('login');
			await loginToTestAccount(page);
			await allowE2bUpload(page);
			await startNewChat(page);
			await hold(page, 2_000);

			// 1. The request and the code: a hosted Project with the app, its logic module and unit tests.
			scene('prompt-build');
			await typeAndSend(page, PROMPT_BUILD);
			scene('wait-build');
			await waitForTurn(page);
			const chatId = [...ownedChatIds][0];
			await recordOwnedProject(page, chatId);
			scene('result-build');
			const created = page.getByTestId('project-created-event').first();
			await expect(created, 'Created project event').toBeVisible({ timeout: 60_000 });
			await proof.assert('promo.code_files', async () => {
				const cards = codeCards(lastAssistant(page));
				await expect(cards.filter({ hasText: 'package.json' }).first()).toBeVisible({ timeout: 60_000 });
				expect(await cards.count(), 'several files written').toBeGreaterThan(2);
			});
			await created.evaluate((el: Element) => el.scrollIntoView({ block: 'center' }));
			await hold(page, 2_500);
			await tourReply(page);
			await shot(page, testInfo, 'promo-01-code');
			await proof.checkpoint('promo-code');

			// 2. Install, unit tests, build and commit in the Project workspace.
			scene('prompt-checks');
			await typeAndSend(page, PROMPT_CHECKS);
			scene('wait-checks');
			await waitForTurn(page);
			scene('result-checks');
			await proof.assert('promo.checks', async () => {
				const reply = lastAssistant(page);
				await expect(reply.locator('[data-testid="embed-preview"][data-app-id="code"]').first()).toBeVisible({ timeout: 60_000 });
				const text = commandText(await reply.innerText());
				expect(text, 'install ran').toMatch(/\b(npm|pnpm|yarn)\s+(i|install|ci)\b/i);
				expect(text, 'unit tests ran').toMatch(/\bvitest\b|\b(npm|pnpm|yarn)\s+(run\s+)?test\b/i);
				expect(text, 'build ran').toMatch(/\b(npm|pnpm|yarn)\s+(run\s+)?build\b|\bvite\s+build\b/i);
				expect(text, 'the reply names the commit').toMatch(/\b[0-9a-f]{7}\b/);
			});
			await tourReply(page);
			await shot(page, testInfo, 'promo-02-checks');
			await proof.checkpoint('promo-checks');

			// 3. The live preview of the app from the Project sandbox.
			scene('preview');
			await showPreview(page, chatId, testInfo, 'promo-03-preview');
			await proof.assert('promo.preview', async () => {
				await expect(page.getByTestId('application-preview-iframe')).toBeVisible();
			});
			await proof.checkpoint('promo-preview');
			await closePreview(page);

			// 4. The follow-up change: read, plan, edit logic + UI + tests, rerun the checks, commit.
			scene('prompt-follow-up');
			await lastAssistant(page).evaluate((el: Element) => el.scrollIntoView({ block: 'end' }));
			await typeAndSend(page, PROMPT_FOLLOW_UP);
			scene('wait-follow-up');
			await waitForTurn(page);
			scene('result-follow-up');
			const editedFiles = await codeCards(lastAssistant(page)).count();
			await tourReply(page);
			scene('prompt-follow-up-checks');
			await typeAndSend(page, PROMPT_FOLLOW_UP_CHECKS);
			scene('wait-follow-up-checks');
			await waitForTurn(page);
			scene('result-follow-up-checks');
			await proof.assert('promo.follow_up', async () => {
				expect(editedFiles, 'edited files in the follow-up').toBeGreaterThan(1);
				expect(commandText(await lastAssistant(page).innerText()), 'the follow-up names its commit').toMatch(/\b[0-9a-f]{7}\b/);
			});
			await tourReply(page);
			await shot(page, testInfo, 'promo-04-follow-up');
			await proof.checkpoint('promo-follow-up');

			// 5. The preview with the new feature.
			scene('preview-2');
			await showPreview(page, chatId, testInfo, 'promo-05-preview-2');
			await proof.checkpoint('promo-preview-2');
			await closePreview(page);

			// 6. Git history: the Project Timeline with both commits, newest expanded.
			scene('history');
			await page.goto(`${BASE_URL}/projects/${encodeURIComponent(ownedProjectId)}`, { waitUntil: 'domcontentloaded' });
			await expect(page.getByTestId('project-workspace-header')).toBeVisible({ timeout: 60_000 });
			await page.getByTestId('project-tab-folders').click();
			await expect(page.getByTestId('project-folders-panel')).toBeVisible({ timeout: 60_000 });
			await hold(page, 3_000);
			await shot(page, testInfo, 'promo-06-files');
			await page.getByTestId('project-tab-timeline').click();
			const commits = page.locator('[data-testid^="project-timeline-commit-toggle-"]');
			await proof.assert('promo.history', async () => {
				await expect(page.getByTestId('project-timeline-panel')).toBeVisible({ timeout: 60_000 });
				await expect.poll(() => commits.count(), { timeout: 60_000 }).toBeGreaterThan(1);
			});
			await hold(page, 2_000);
			await commits.first().click();
			await hold(page, 4_000);
			await shot(page, testInfo, 'promo-07-timeline');
			await proof.checkpoint('promo-history');
			scene('end');
			await proof.attach();
		} finally {
			scene('done');
			await testInfo.attach('promo-scenes', { body: Buffer.from(JSON.stringify(scenes, null, 2)), contentType: 'application/json' });
			require('node:fs').writeFileSync(testInfo.outputPath('promo-scenes.json'), JSON.stringify(scenes, null, 2));
			require('node:fs').writeFileSync(testInfo.outputPath('promo-models.json'), JSON.stringify(answeredBy, null, 2));
		}
	});
});
