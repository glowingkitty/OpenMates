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
	const workflowId = await seedWorkflow(page, { run: true });

	// ── Workflows ──
	const steps = async () => {
		// Trigger, forecast, check, and the message that follows the check on an unnamed edge.
		await expect(page.getByTestId('tl-workflow-step')).toHaveCount(4, { timeout: 60_000 });
		await expect(page.getByTestId('tl-workflow-step').last()).toBeVisible();
	};
	const flowCard = async () => {
		await expect(page.locator(`[data-testid="tl-workflow-card"][data-workflow-id="${workflowId}"]`)).toBeVisible({ timeout: 60_000 });
	};
	await shootState(page, 'L_flow', 'view=workflows', 'tl-workflows', flowCard);
	await shootState(page, 'flow', 'view=workflows', 'tl-workflows', flowCard);
	const row = page.locator(`[data-testid="tl-own-row"][data-workflow-id="${workflowId}"]`).filter({ hasText: FLOW_TITLE });
	await shootState(page, 'own', 'view=own', 'tl-own', async () => {
		await expect(row).toBeVisible({ timeout: 60_000 });
		await expect(row.getByTestId('tl-own-switch')).toBeChecked();
	});
	await shootState(page, 'wf1', `view=workflow&workflow=${workflowId}`, 'tl-workflow', steps);
	await shootState(page, 'L_wf', `view=workflow&workflow=${workflowId}`, 'tl-workflow', steps);
	await shootState(page, 'wruns', `view=workflow&workflow=${workflowId}&tab=runs`, 'tl-workflow', async () => {
		await expect(page.getByTestId('tl-workflow-run').first()).toBeVisible({ timeout: 60_000 });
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
