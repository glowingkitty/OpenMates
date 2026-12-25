/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): projects and tasks with the data of a real signed-in
 * test account. Opens every screen by its direct link and attaches `<state>-<theme>.png` for
 * each design picture (phone 390x844, `L_` laptop 1280x800). A status changed in the new
 * interface must still be there after a reload. Workflows: timeline-area-e-workflows.spec.ts.
 */
export {};
import type { Page } from '@playwright/test';
import { cardNames, glideNames, watchGlides } from './helpers/glide-names';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { attachShot, openTimeline, shootState } = require('./helpers/shoot-state');
const { CODE_FILE, PROJECT_NAME, seedProjectsAndTasks } = require('./helpers/seed-projects-tasks-workflows');

const { email, password, otpKey } = getTestAccount();

// A retry would seed the same account a second time and prove nothing new.
test.describe.configure({ retries: 0 });
// CLI chat sends wait for a recovery job, which the isolated stack only runs in this epoch.
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-area-e.spec.ts'));

// contract-test: tooling
test('timeline: projects and tasks show and change real data', async ({ page }: { page: Page }) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	page.on('pageerror', (e) => {
		pageErrors.push(e.message.slice(0, 300));
		console.log(`[page error] ${(e.stack ?? e.message).slice(0, 900)}`);
	});
	const { projectId, chatId, doingTaskId } = await seedProjectsAndTasks(page);

	// ── Projects ──
	const tile = page.locator(`[data-testid="tl-project-tile"][data-project-id="${projectId}"]`);
	const projectTiles = async () => {
		await expect(tile).toContainText(PROJECT_NAME, { timeout: 60_000 });
	};
	await shootState(page, 'proj', 'view=projects', 'tl-projects', projectTiles);
	await shootState(page, 'L_proj', 'view=projects', 'tl-projects', projectTiles);
	const projectReady = async () => {
		await expect(page.getByTestId('tl-project-file').filter({ hasText: 'Shopping list' })).toBeVisible({ timeout: 60_000 });
		await expect(page.locator(`[data-testid="tl-project-chat"][data-chat-id="${chatId}"]`)).toBeVisible({ timeout: 60_000 });
	};
	await shootState(page, 'project', `view=project&project=${encodeURIComponent(PROJECT_NAME)}`, 'tl-project', projectReady);
	await shootState(page, 'L_project', `view=project&project=${encodeURIComponent(PROJECT_NAME)}`, 'tl-project', projectReady);
	// ── A chat opened from its project: only its own picture glides, so no neighbour is painted over the open chat ──
	await watchGlides(page);
	const own = [`c-${chatId}`];
	const cards = page.getByTestId('tl-project-chat');
	for (const [name, width, height] of [['phone', 390, 844], ['laptop', 1280, 800]] as const) {
		await page.setViewportSize({ width, height });
		await openTimeline(page, `view=project&project=${encodeURIComponent(PROJECT_NAME)}&theme=light`, 'tl-project');
		await projectReady();
		await expect(cards).toHaveCount(2);
		expect(await cardNames(page), 'no card is named at rest').toEqual([]);
		await page.locator(`[data-testid="tl-project-chat"][data-chat-id="${chatId}"]`).click();
		await expect(page.getByTestId('tl-card-screen')).toBeVisible({ timeout: 30_000 });
		await expect.poll(() => cardNames(page), 'no name stays after opening').toEqual([]);
		const opened = await glideNames(page);
		expect(opened, 'opening is one glide').toHaveLength(1);
		expect(opened[0].before, 'only the pressed card sets off').toEqual(own);
		expect(opened[0].after.filter((n: string) => n !== own[0]), 'no neighbour is named on the open chat').toEqual([]);
		await attachShot(page, `project-chat-open-${name}`);
		await page.getByTestId('tl-back').click();
		await expect(page.getByTestId('tl-card-screen')).toHaveCount(0);
		await expect.poll(() => cardNames(page), 'no name stays after closing').toEqual([]);
		const closed = await glideNames(page);
		expect(closed, 'closing is one more glide').toHaveLength(2);
		expect(closed[1].after, 'it returns to its own card').toEqual(own);
		await attachShot(page, `project-chat-closed-${name}`);
	}
	const inProject = `view=folder&project=${encodeURIComponent(PROJECT_NAME)}`;
	const quotes = page.getByTestId('tl-folder-tile').filter({ hasText: 'Quotes' });
	const offer = page.getByTestId('tl-folder-file').filter({ hasText: 'Plumber offer' });
	await shootState(page, 'folders', inProject, 'tl-folder', async () => {
		await expect(quotes).toBeVisible({ timeout: 60_000 });
	});
	await quotes.click();
	await expect(offer).toBeVisible({ timeout: 30_000 });
	await shootState(page, 'folder', `${inProject}&folder=first`, 'tl-folder', async () => {
		await expect(offer).toBeVisible({ timeout: 60_000 });
	});
	await page.getByTestId('tl-folder-file').first().click();
	await expect(page.getByTestId('tl-file-fullscreen')).toBeVisible({ timeout: 30_000 });
	await attachShot(page, 'file-open-dark');
	await page.getByTestId('tl-full-back').click();
	await expect(page.getByTestId('tl-file-fullscreen')).toHaveCount(0);

	// A program file is drawn like an answer and opens in the frame every result has.
	const code = page.getByTestId('tl-folder-file').filter({ hasText: CODE_FILE });
	for (const [name, width, height] of [['phone', 390, 844], ['laptop', 1280, 800]] as const) {
		await page.setViewportSize({ width, height });
		await openTimeline(page, `${inProject}&theme=light`, 'tl-folder');
		// A file's picture is drawn when its tile comes near the screen; on a laptop this one is below it.
		await code.scrollIntoViewIfNeeded({ timeout: 60_000 });
		await expect(code.getByTestId('tl-file-open')).toContainText('tiles_needed', { timeout: 60_000 });
		await expect(page.getByTestId('tl-folder-file').getByTestId('embed-preview'), 'no written file in the old preview').toHaveCount(0);
		await attachShot(page, `project-files-${name}`);
		await code.getByTestId('tl-file-open').click();
		const full = page.getByTestId('tl-file-fullscreen');
		await expect(full).toBeVisible({ timeout: 30_000 });
		await expect(full).toContainText('per_tile', { timeout: 30_000 });
		await expect(page.getByTestId('tl-back'), 'one header only').toHaveCount(0);
		await attachShot(page, `code-file-open-${name}`);
		await page.keyboard.press('Escape');
		await expect(full).toHaveCount(0);
		await expect(page.getByTestId('tl-back')).toHaveCount(1);
	}

	// ── Tasks ──
	const inColumn = (key: string, title: string) =>
		page.getByTestId(`tl-task-column-${key}`).getByTestId('tl-task-card').filter({ hasText: title });
	const board = async () => {
		await expect(inColumn('todo', 'Choose the worktop')).toHaveCount(1, { timeout: 60_000 });
		await expect(inColumn('doing', 'Measure the kitchen walls')).toHaveCount(1);
		await expect(inColumn('done', 'Collect photos of the old kitchen')).toHaveCount(1);
	};
	await shootState(page, 'tasks', 'view=tasks', 'tl-tasks', board);
	await shootState(page, 'L_tasks', 'view=tasks', 'tl-tasks', board);
	await shootState(page, 'done', 'view=tasks', 'tl-tasks', async () => {
		await board();
		await page.getByTestId('tl-task-column-done').scrollIntoViewIfNeeded();
	});
	const taskReady = async () => {
		await expect(page.getByTestId('tl-task-title')).toContainText('Measure the kitchen walls', { timeout: 60_000 });
	};
	await shootState(page, 'L_task', `view=task&task=${doingTaskId}`, 'tl-task', taskReady);
	await shootState(page, 'task', `view=task&task=${doingTaskId}`, 'tl-task', taskReady);
	await page.getByTestId('tl-task-status-done').click();
	await expect(page.getByTestId('tl-task-status-done')).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
	await expect(page.getByTestId('tl-task-error')).toHaveCount(0);
	await openTimeline(page, 'view=tasks', 'tl-tasks');
	await expect(inColumn('done', 'Measure the kitchen walls')).toHaveCount(1, { timeout: 60_000 });

	expect(pageErrors).toEqual([]);
});
