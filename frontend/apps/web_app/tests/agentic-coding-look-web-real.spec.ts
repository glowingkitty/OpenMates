/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
// playwright-account: required reason=real_ai_personal_dev_only
// proof-audio: not_required reason=no audio in the coding flow
/**
 * Real recording of how agentic coding looks in a chat (real inference, dev only, no mocks; TASK-8904).
 *
 * One 1080p laptop flow per Project location, chosen with OPENMATES_PROOF_LOOK_LOCATION:
 * - machine: the existing "Habit tracker" Project whose folder lives on a connected remote-access
 *   machine (the host must be running and connected).
 * - cloud: a setup chat first asks OpenMates to create the hosted "Workout log" Project and write its
 *   files (shown as new-file code cards); the run deletes that Project and its chats at the end.
 * Then a fresh chat sends a normal request that does not name the Project. The spec asserts: the
 * Project focus activation is shown; files stream as live code cards and edits as diff cards (only
 * the change, never the whole file); with more than 5 files the finished files collapse into the
 * folder card; no Project "change"/"create" tool entries; a card opens the code fullscreen whose
 * "Open in Project" action opens that file in the Project; the reply ends with a Project link.
 * Writes look-scenes.json (scene start/end on the video clock) for cutting.
 *
 * Run through scripts/agentic_coding_look_web_real_test.py; never in CI.
 */
export {};

import { writeFile } from 'node:fs/promises';
import type { Locator, Page, TestInfo } from '@playwright/test';

const { test, expect } = require('./helpers/cookie-audit');
const {
	focusMessageEditor, loginToTestAccount, startNewChat, waitForAssistantMessage, deleteActiveChat,
} = require('./helpers/chat-test-helpers');
const { getTestAccount } = require('./signup-flow-helpers');

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
const API_BASE_URL = BASE_URL.replace('://app.', '://api.');
const LOCATION = process.env.OPENMATES_PROOF_LOOK_LOCATION === 'cloud' ? 'cloud' : 'machine';
const PROJECT_NAME = process.env.OPENMATES_PROOF_LOOK_PROJECT
	|| (LOCATION === 'cloud' ? 'Workout log' : 'Habit tracker');
/** Anthropic direct first (owner, 3 Dec and TASK-8904); override for Gemini 3.8 Flash or Mercury 3. */
const MODEL_QUERY = process.env.OPENMATES_PROOF_LOOK_MODEL_QUERY || 'claude-haiku-5-5';
const MODEL_NAME = process.env.OPENMATES_PROOF_LOOK_MODEL_NAME || 'Claude Haiku 5.5';
/** More than this many files in one reply collapse into the folder card. */
const FOLDER_CARD_THRESHOLD = 5;
const TURN_TIMEOUT = 900_000;
const SIZE = { width: 1920, height: 1080 };
const TYPE_DELAY_MS = 14;

const PROMPT_SETUP = 'Create a new cloud Project named Workout log and write a small plain JavaScript web app '
	+ 'into it, no build step: index.html with a form to log a workout (activity and minutes), '
	+ 'src/workouts.js with the logic (add a workout, total minutes), src/app.js for the page, '
	+ 'src/styles.css, test/workouts.test.js using node:test, and a short README.md. Only write the files.';
const PROMPT_EDIT = LOCATION === 'cloud'
	? 'In my workout app, add a weekly summary page: for each activity it shows the minutes of the last '
		+ '7 days. Put the logic in its own module with unit tests, give the page its own script and '
		+ 'stylesheet, link it from the main page and mention it in the README. Only change what is needed.'
	: 'In my habit app, add a weekly overview page: for each habit it shows how many of the last 7 days '
		+ 'were done. Put the logic in its own module with unit tests, give the page its own script and '
		+ 'stylesheet, link it from the main page and mention it in the README. Only change what is needed.';

const ownedChatIds = new Set<string>();
let ownedProjectId = '';
const scenes: { scene: string; startMs: number; endMs?: number }[] = [];
let pageOpenedAt = 0;

function requireDirectDevRealInference(): void {
	const harnessRun = process.env.OPENMATES_PROOF_REAL_DEV === '1';
	if (process.env.GITHUB_ACTIONS || process.env.OPENMATES_CI_ISOLATED === '1' || (process.env.CI && !harnessRun)) {
		throw new Error('This real-inference recording is dev-only and must never run in CI.');
	}
	if (process.env.E2E_USE_MOCKS || process.env.E2E_USE_LIVE_MOCKS) {
		throw new Error('This recording requires real inference; mock replay must be disabled.');
	}
	if (!new URL(BASE_URL).hostname.includes('.dev.')) throw new Error('This recording may target only the dev web host.');
}

function scene(name: string): void {
	const now = Date.now() - pageOpenedAt;
	const open = scenes[scenes.length - 1];
	if (open && open.endMs === undefined) open.endMs = now;
	scenes.push({ scene: name, startMs: now });
}

async function shot(page: Page, testInfo: any, name: string): Promise<void> {
	await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

/** A short pause so a viewer can read what just appeared; recording pacing, not a wait for state. */
async function hold(page: Page, ms = 2_500): Promise<void> {
	// playwright-determinism: allow recording pacing pause for the viewer, not a state wait
	await page.waitForTimeout(ms);
}

function lastAssistant(page: Page): Locator {
	return page.getByTestId('message-assistant').last();
}

/** Writes a text file into the test's output folder and returns its path. */
async function saveText(testInfo: TestInfo, name: string, text: string): Promise<string> {
	const file = testInfo.outputPath(name);
	await writeFile(file, text, 'utf8');
	return file;
}

function codeCards(scope: Locator): Locator {
	return scope.locator('[data-testid="embed-preview"][data-app-id="code"][data-skill-id="code"]');
}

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

/** Types the prompt visibly (or pastes a long setup prompt), adds the model mention and sends. */
async function typeAndSend(page: Page, prompt: string, visible = true): Promise<void> {
	const before = await page.getByTestId('message-user').count();
	await focusMessageEditor(page.getByTestId('message-editor'));
	await page.keyboard.press('End');
	if (visible) await page.keyboard.type(prompt, { delay: TYPE_DELAY_MS });
	else await page.keyboard.insertText(prompt);
	await page.keyboard.insertText(` @${MODEL_QUERY}`);
	const dropdown = page.getByTestId('mention-dropdown');
	await expect(dropdown.getByTestId('mention-result-name').filter({ hasText: MODEL_NAME }).first()).toBeVisible({ timeout: 10_000 });
	await page.keyboard.press('Tab');
	await expect(dropdown).not.toBeVisible({ timeout: 3_000 });
	await hold(page, 1_200);
	await page.getByTestId('message-field').getByTestId('composer-send-button').click();
	await expect(page.getByTestId('message-user')).toHaveCount(before + 1, { timeout: 30_000 });
	await recordOwnedChat(page);
}

async function hasAnswerText(page: Page): Promise<boolean> {
	const text = (await lastAssistant(page).innerText()).replace(/Activated '[^']*'/g, '').replace(/generated by[^\n]*/gi, '');
	return text.replace(/\s+/g, ' ').trim().length > 40;
}

type StreamObservation = { liveCards: number; maxCards: number; folderCardWhileStreaming: boolean; approvedCommands: number };

/**
 * Waits for the turn to end (answer text, no stop button or typing indicator for 8 s) while
 * recording what streamed: how many code cards were seen still processing, and the most cards.
 */
async function waitForTurn(page: Page): Promise<StreamObservation> {
	await waitForAssistantMessage(page, { timeout: TURN_TIMEOUT });
	const busy = page.locator('[data-testid="stop-processing-button"]:visible, [data-testid="typing-indicator"]:visible');
	const observed: StreamObservation = { liveCards: 0, maxCards: 0, folderCardWhileStreaming: false, approvedCommands: 0 };
	let idleSince = 0;
	await expect.poll(async () => {
		const reply = lastAssistant(page);
		// The user approves a command the assistant asks to run (after Jev's risk review), as a person would.
		const approve = page.getByTestId('remote-command-approve').filter({ visible: true });
		if (await approve.count() > 0) {
			observed.approvedCommands += 1;
			await approve.first().scrollIntoViewIfNeeded();
			await hold(page, 2_000);
			await approve.first().click();
		}
		const cards = codeCards(reply);
		observed.maxCards = Math.max(observed.maxCards, await cards.count());
		observed.liveCards = Math.max(observed.liveCards,
			await cards.and(page.locator('[data-status="processing"]')).count());
		if (await busy.count() > 0 && await reply.getByTestId('chat-project-folder-card').count() > 0) {
			observed.folderCardWhileStreaming = true;
		}
		if (await busy.count() > 0 || !(await hasAnswerText(page))) { idleSince = 0; return false; }
		idleSince ||= Date.now();
		return Date.now() - idleSince >= 8_000;
	}, { timeout: TURN_TIMEOUT, intervals: [250] }).toBe(true);
	const generatedBy = lastAssistant(page).getByTestId('generated-by');
	await expect(generatedBy).toBeVisible({ timeout: 120_000 });
	await expect(generatedBy, 'the reply comes from the selected model').toContainText(MODEL_NAME);
	return observed;
}

/** The Project focus activation is visible in the reply and names the Project. */
async function expectFocusActivation(page: Page): Promise<void> {
	// While streaming the focus bar shows it; once the activity row collapses, its header names it.
	const activation = page.getByTestId('focus-mode-bar')
		.or(page.getByTestId('assistant-activity-summary-text')).filter({ hasText: PROJECT_NAME });
	await expect(activation.last(), `"Work on ${PROJECT_NAME}" activation in the chat`).toBeVisible({ timeout: 240_000 });
}

/** No legacy Project file tool entries: files show only as code/diff cards. */
async function expectNoFileToolEntries(reply: Locator): Promise<void> {
	await expect(reply.locator('[data-testid="embed-preview"][data-app-id="projects"][data-skill-id="change"]')).toHaveCount(0);
	await expect(reply.locator('[data-testid="embed-preview"][data-app-id="projects"][data-skill-id="create"]')).toHaveCount(0);
}

/** Opens a card's fullscreen; returns its code text. */
async function openCard(page: Page, card: Locator): Promise<string> {
	await card.scrollIntoViewIfNeeded();
	await hold(page, 1_000);
	await card.click();
	const code = page.getByTestId('code-fullscreen-code');
	await expect(code, 'code fullscreen').toBeVisible({ timeout: 30_000 });
	return code.innerText();
}

async function recordOwnedProject(page: Page, chatId: string): Promise<string> {
	return page.evaluate(async ({ apiBaseUrl, id }) => {
		const response = await fetch(`${apiBaseUrl}/v1/projects/focus/current?chat_id=${encodeURIComponent(id)}`, { credentials: 'include' });
		if (!response.ok) return '';
		const body = await response.json() as { focus?: { project_id?: string } | null };
		return body.focus?.project_id ?? '';
	}, { apiBaseUrl: API_BASE_URL, id: chatId });
}

/** Deletes the chats of this run and, for cloud, the Project it created (also after a failure). */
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
		} else {
			// The Project overview has no delete control: send the same request the header's button sends.
			const response = await page.request.delete(`${API_BASE_URL}/v1/projects/${encodeURIComponent(ownedProjectId)}?confirmation_project_id=${encodeURIComponent(ownedProjectId)}`)
				.catch(() => null);
			if (!response?.ok()) failures.push(`project ${ownedProjectId}`);
		}
	}
	return failures;
}

/** Routing metadata of stream frames only (never message content): which task, final or interim, recovery ids. */
const FRAME_KEYS = ['task_id', 'message_id', 'user_message_id', 'sequence', 'is_final_chunk', 'is_final',
	'awaiting_async_skill_continuation', 'waiting_for_skill_completion', 'is_project_operation_pending',
	'recovery_turn_id', 'recovery_job_id', 'recovery_protocol_version', 'status'];
const wsFrames: string[] = [];
function recordFrameMetadata(text: string): void {
	let frame: Record<string, unknown>;
	try { frame = JSON.parse(text); } catch { return; }
	if (!frame || typeof frame !== 'object') return;
	const payload = (frame.payload && typeof frame.payload === 'object' ? frame.payload : frame) as Record<string, unknown>;
	const kept = Object.fromEntries(FRAME_KEYS.filter((key) => key in payload).map((key) => [key, payload[key]]));
	const type = frame.type ?? frame.event;
	if (typeof type === 'string' && !/pong|ping|heartbeat/i.test(type)) {
		wsFrames.push(`${new Date().toISOString()} ${type} ${JSON.stringify(kept)}`);
	}
}

test.use({ viewport: SIZE, video: { mode: 'on', size: SIZE }, colorScheme: 'light', actionTimeout: 60_000, navigationTimeout: 60_000 });

test.describe(`Agentic coding look in a ${LOCATION} Project (real inference, dev only)`, () => {
	test.describe.configure({ mode: 'serial', retries: 0 });
	test.beforeAll(() => { requireDirectDevRealInference(); });

	test.afterEach(async ({ page: _page }: { page: Page }, testInfo: TestInfo) => {
		await testInfo.attach('ws-frames', { path: await saveText(testInfo, 'ws-frames.txt', wsFrames.join('\n')), contentType: 'text/plain' });
	});

	test.afterAll(async ({ browser }: { browser: any }) => {
		if (process.env.OPENMATES_PROOF_LOOK_KEEP === '1' || (!ownedChatIds.size && !ownedProjectId)) return;
		// playwright-determinism: allow cleanup context after the recorded test; login helper sets its own state
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		try {
			const page = await context.newPage();
			await hideDevNotices(page);
			await loginToTestAccount(page);
			const failures = await deleteOwnedData(page);
			expect(failures, 'chats and Project of this run that could not be deleted').toEqual([]);
		} finally {
			await context.close();
		}
	});

	// contract-test: direct surface=gui.web assertions=projects.agentic.files-as-code-embeds,projects.agentic.folder-card,projects.agentic.card-opens-project-file,projects.agentic.focus-visible-and-project-link
	test(`laptop 1080p: ${LOCATION} Project edited from a request that does not name it`, async ({ page }: { page: Page }, testInfo: any) => {
		test.setTimeout(3_600_000);
		test.skip(!getTestAccount().email, 'Test account credentials required.');
		pageOpenedAt = Date.now();
		page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
			if (typeof payload === 'string') recordFrameMetadata(payload);
		}));
		await hideDevNotices(page);
		await loginToTestAccount(page);

		if (LOCATION === 'cloud') {
			scene('setup');
			await startNewChat(page);
			await typeAndSend(page, PROMPT_SETUP, false);
			const setup = await waitForTurn(page);
			const setupReply = lastAssistant(page);
			ownedProjectId = await recordOwnedProject(page, await recordOwnedChat(page));
			expect(ownedProjectId, 'the setup chat created and focused the cloud Project').not.toBe('');
			expect(setup.liveCards, 'new files streamed as live code cards').toBeGreaterThan(0);
			await expectNoFileToolEntries(setupReply);
			await shot(page, testInfo, 'cloud-setup-reply');
		}

		scene('request');
		await startNewChat(page);
		await hold(page, 1_500);
		await typeAndSend(page, PROMPT_EDIT);
		const chatId = await recordOwnedChat(page);

		scene('activation');
		await expectFocusActivation(page);
		await shot(page, testInfo, 'focus-activation');

		scene('streaming');
		const observed = await waitForTurn(page);
		const reply = lastAssistant(page);
		console.log(`[look] stream ${JSON.stringify(observed)}`);
		// The run deletes its chat afterwards: keep what the reply rendered (demo files only) for diagnosis.
		await testInfo.attach('reply-text', { path: await saveText(testInfo, 'reply-text.txt', await reply.innerText()), contentType: 'text/plain' });
		await testInfo.attach('reply-outline', {
			path: await saveText(testInfo, 'reply-outline.txt', await reply.evaluate((root) => [...root.querySelectorAll('[data-testid], pre, code')]
				.map((el) => `${el.tagName.toLowerCase()} ${el.getAttribute('data-testid') ?? ''} ${el.getAttribute('data-app-id') ?? ''}/${el.getAttribute('data-skill-id') ?? ''} ${el.getAttribute('data-status') ?? ''}`)
				.join('\n'))),
			contentType: 'text/plain',
		});
		await expectFocusActivation(page);
		expect(observed.liveCards, 'files streamed as live code/diff cards').toBeGreaterThan(0);
		await expectNoFileToolEntries(reply);
		const projectId = await recordOwnedProject(page, chatId);
		expect(projectId, 'the request focused a Project').not.toBe('');
		if (LOCATION === 'cloud') expect(projectId, 'the cloud request picked the Workout log Project').toBe(ownedProjectId);
		await shot(page, testInfo, 'reply-cards');

		scene('folder-card');
		const folderCard = reply.getByTestId('chat-project-folder-card');
		const files = Math.max(observed.maxCards, await codeCards(reply).count()
			+ await folderCard.getByTestId('chat-project-folder-card-file').count());
		if (files > FOLDER_CARD_THRESHOLD) {
			await expect(folderCard, 'more than 5 files collapse into the folder card').toBeVisible();
			const entries = folderCard.getByTestId('chat-project-folder-card-file');
			await expect(entries.first()).toBeVisible();
			for (const marker of await entries.getByTestId('chat-project-folder-card-file-state').allInnerTexts()) {
				expect(marker.trim().toLowerCase(), 'each folder card file is marked new or changed').toMatch(/^(new|changed)$/);
			}
			await folderCard.scrollIntoViewIfNeeded();
			await hold(page, 3_000);
			await shot(page, testInfo, 'folder-card');
		}

		scene('fullscreen');
		// A Project file: from the folder card when the files collapsed into it, else its live card.
		const folderFiles = folderCard.getByTestId('chat-project-folder-card-file');
		const card = (await folderFiles.count()) > 0 ? folderFiles.first() : codeCards(reply).first();
		const code = await openCard(page, card);
		const looksLikeDiff = /^@@ .* @@/m.test(code) || /^[+-](?![+-])/m.test(code);
		console.log(`[look] fullscreen opened, diff=${looksLikeDiff}, ${code.split('\n').length} lines`);
		const openInProject = page.getByTestId('code-fullscreen-open-in-project');
		await expect(openInProject, 'fullscreen links to the file in the Project').toBeVisible();
		await hold(page, 2_500);
		await shot(page, testInfo, 'fullscreen');
		await openInProject.click();
		await expect.poll(() => decodeURIComponent(page.url()), { timeout: 30_000 }).toContain(`project-id=${projectId}`);
		await expect(page.getByTestId('project-workspace-header'), 'the Project opens').toBeVisible({ timeout: 60_000 });
		await hold(page, 3_000);
		await shot(page, testInfo, 'project-file');

		scene('final-link');
		await page.goto(`${BASE_URL}/#chat-id=${encodeURIComponent(chatId)}`, { waitUntil: 'domcontentloaded' });
		const finalLink = lastAssistant(page).locator(`a[href*="project-id=${projectId}"]`).last();
		await expect(finalLink, 'the reply ends with a link to the Project').toBeVisible({ timeout: 120_000 });
		await finalLink.scrollIntoViewIfNeeded();
		await hold(page, 2_000);
		await finalLink.click();
		// The reply's Project link opens the Project itself (its overview), not one file.
		await expect(page.getByTestId('project-workspace-header').or(page.getByTestId('project-overview-panel')).first(),
			'the final link opens the Project').toBeVisible({ timeout: 60_000 });
		await hold(page, 3_000);
		await shot(page, testInfo, 'project-from-final-link');
		scene('end');

		require('node:fs').writeFileSync(testInfo.outputPath('look-scenes.json'), JSON.stringify({ location: LOCATION, scenes, observed }, null, 2));
	});
});
