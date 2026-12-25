/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Timeline interface (/dev/timeline): workflows and "What it may do on its own" with one real
 * workflow and its real finished run (open weather provider, CI group workflow_weather).
 * Attaches `<state>-<theme>.png` for each design picture. The switch on the permission screen
 * is the workflow's own switch: turning it off there must hold after a reload.
 */
export {};
import type { Page } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { attachShot, openTimeline, shootState } = require('./helpers/shoot-state');
const { FLOW_TITLE, seedWorkflow } = require('./helpers/seed-projects-tasks-workflows');

const { email, password, otpKey } = getTestAccount();

// A retry would seed the same account a second time and prove nothing new.
test.describe.configure({ retries: 0 });

// contract-test: tooling
test('timeline: workflows and permissions show and change real data', async ({ page }: { page: Page }) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const pageErrors: string[] = [];
	page.on('pageerror', (e) => {
		pageErrors.push(e.message.slice(0, 300));
		console.log(`[page error] ${(e.stack ?? e.message).slice(0, 900)}`);
	});
	const step = page.getByTestId('tl-workflow-step');
	const workflowId = await seedWorkflow(page, {
		run: true,
		// ── A step edited from elsewhere while its workflow is open is marked, and only that step ──
		whileOpen: async (id: string, setTime: (time: string) => Promise<void>) => {
			await page.setViewportSize({ width: 390, height: 844 });
			for (const [theme, time, words] of [['light', '08:30', 'Every day, 8:30'], ['dark', '07:00', 'Every day, 7:00']]) {
				await openTimeline(page, `view=workflow&workflow=${id}&theme=${theme}`, 'tl-workflow');
				await expect(step).toHaveCount(4, { timeout: 60_000 });
				await expect(step.first()).not.toContainText(words);
				await expect(page.locator('[data-testid="tl-workflow-step"][data-changed="true"]')).toHaveCount(0);
				await setTime(time);
				await expect(step.first()).toContainText(words, { timeout: 30_000 });
				await expect(step.first()).toContainText('Changed');
				await expect(page.locator('[data-testid="tl-workflow-step"][data-changed="true"]')).toHaveCount(1);
				await attachShot(page, `wedit-${theme}`);
			}
		}
	});

	// ── Workflows ──
	const steps = async () => {
		// Trigger, forecast, check, and the message that follows the check on an unnamed edge.
		await expect(page.getByTestId('tl-workflow-step')).toHaveCount(4, { timeout: 60_000 });
		await expect(page.getByTestId('tl-workflow-step').last()).toBeVisible();
		await expect(page.getByTestId('tl-workflow-step').filter({ hasText: 'Rain expected?' })).toHaveCount(1);
	};
	const flowCard = async () => {
		await expect(page.locator(`[data-testid="tl-workflow-card"][data-workflow-id="${workflowId}"]`)).toBeVisible({ timeout: 60_000 });
	};
	await shootState(page, 'L_flow', 'view=workflows', 'tl-workflows', flowCard);
	await shootState(page, 'flow', 'view=workflows', 'tl-workflows', flowCard);
	const row = page.getByTestId(`tl-own-${workflowId}`).filter({ hasText: FLOW_TITLE });
	await shootState(page, 'own', 'view=own', 'tl-own', async () => {
		await expect(row).toBeVisible({ timeout: 60_000 });
		await expect(row.getByTestId(`tl-own-${workflowId}-switch`)).toBeChecked();
	});
	await shootState(page, 'wf1', `view=workflow&workflow=${workflowId}`, 'tl-workflow', steps);
	await shootState(page, 'L_wf', `view=workflow&workflow=${workflowId}`, 'tl-workflow', steps);
	await shootState(page, 'wruns', `view=workflow&workflow=${workflowId}&tab=runs`, 'tl-workflow', async () => {
		await expect(page.getByTestId('tl-workflow-run').first()).toBeVisible({ timeout: 60_000 });
	});
	// ── A finished run opens the chat its message arrived in ──
	const runsAddress = new RegExp(`/v1/workflows/${workflowId}/runs(\\?.*)?$`);
	await openTimeline(page, `view=workflow&workflow=${workflowId}&tab=runs`, 'tl-workflow');
	const finished = page.getByTestId('tl-workflow-run').first();
	await expect(finished).toBeEnabled({ timeout: 90_000 });
	// The open page reads its runs again every few seconds.
	const listed = await (await page.waitForResponse((r) => r.request().method() === 'GET' && runsAddress.test(r.url()) && r.ok(), { timeout: 30_000 })).json();
	const chatId = Object.values(listed.runs[0].output_summary.deliveries as Record<string, { chat_id: string }>)[0].chat_id;
	await finished.click();
	const opened = page.locator(`[data-testid="tl-card-screen"][data-card-id="${chatId}"]`).first();
	await expect(opened).toBeVisible({ timeout: 30_000 });
	await expect(opened).toContainText(/Rain today|Berlin weather/, { timeout: 60_000 });
	await attachShot(page, 'run-chat-light');
	// ── A run that has only just started has no time yet: it says so instead of a day in 1970 ──
	await page.route(runsAddress, async (route) => {
		const answer = await route.fetch();
		const body = await answer.json();
		const [newest, ...older] = body.runs;
		const started = { ...newest, status: 'running', started_at: null, finished_at: null, completion_notification: null };
		await route.fulfill({ response: answer, json: { ...body, runs: [started, ...older] } });
	});
	await shootState(page, 'wrun-started', `view=workflow&workflow=${workflowId}&tab=runs`, 'tl-workflow', async () => {
		await expect(page.getByTestId('tl-workflow-run').first()).toHaveText('Running', { timeout: 60_000 });
	});
	await page.unroute(runsAddress);
	// ── Its planned run stands on the task board under the workflow's own name ──
	await shootState(page, 'tasks-run', 'view=tasks', 'tl-tasks', async () => {
		const planned = page.getByTestId('tl-task-column-todo').getByTestId('tl-task-card').filter({ hasText: FLOW_TITLE });
		await expect(planned).toHaveCount(1, { timeout: 60_000 });
		await expect(page.getByTestId('tl-tasks')).not.toContainText('UTC');
	});
	await openTimeline(page, `view=workflow&workflow=${workflowId}`, 'tl-workflow');
	await steps();
	await page.getByTestId('tl-workflow-step').first().click();
	await expect(page.getByTestId('tl-workflow-step').first()).toHaveAttribute('aria-expanded', 'true');
	await attachShot(page, 'step-open-light');

	// ── What it may do on its own: the switch is the workflow's own switch ──
	await openTimeline(page, 'view=own', 'tl-own');
	const saved = page.waitForResponse((r) => r.request().method() !== 'GET' && r.url().includes(workflowId) && r.ok(), { timeout: 30_000 });
	await row.click();
	await saved;
	await openTimeline(page, `view=workflow&workflow=${workflowId}`, 'tl-workflow');
	await steps();
	await expect(page.getByTestId('tl-workflow-switch')).not.toBeChecked();

	// ── An address without a workflow says so instead of loading for ever ──
	await openTimeline(page, 'view=workflow', 'tl-workflow');
	await expect(page.getByTestId('tl-workflow-none')).toHaveText('Workflow not found');

	expect(pageErrors).toEqual([]);
});
