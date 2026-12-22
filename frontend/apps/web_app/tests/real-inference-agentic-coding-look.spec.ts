/* eslint-disable @typescript-eslint/no-require-imports -- spec helpers are CommonJS, shared with other specs */
// playwright-account: required reason=real_ai_ci_account
// proof-audio: not_required reason=no audio in the coding flow
export {};

/**
 * How agentic coding looks in a chat for a hosted (cloud) Project, with real inference in the
 * `real_inference` CI group: the job's own stack and the complex test model on its own host (no OpenRouter).
 *
 * Setup creates the hosted "Workout log" Project through the CLI and a chat inside it writes its
 * files (live code cards). A fresh chat then sends a request that does not name the Project. Asserts:
 * the Project focus activation is visible; files stream as live code cards in ONE horizontal row;
 * edits are diff cards showing the real file (added rows, no "@@" or "+++" text); more than 5 files
 * collapse into the folder card; no Project create/update tool entries; a card opens fullscreen,
 * whose "Open in Project" action opens that file; the reply ends with a Project link.
 * The Project and the chats of the run are deleted at the end.
 * The machine-folder variant is real-inference-agentic-coding-look-machine.spec.ts.
 *
 * Run: ci_coordinator.py submit --mode e2e --spec real-inference-agentic-coding-look.spec.ts
 */

import type { Page, TestInfo } from '@playwright/test';
import { LookRun, expectNoFileToolEntries, lastAssistant } from './helpers/agentic-coding-look';

const { test, expect } = require('./helpers/cookie-audit');
const { allowE2bUpload } = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');
const { getTestAccount } = require('./signup-flow-helpers');
const { naturalProjectName } = require('./helpers/project-names');
const { requireRealInference } = require('./helpers/real-inference-guard');
const { createWorkflowCliHome, removeWorkflowCliHome, loginWorkflowCliViaPair, runWorkflowCliJson, workflowApiUrl } =
	require('./helpers/workflow-cli-e2e-helpers');

const BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL;

const PROMPT_SETUP = 'Write a small plain JavaScript web app into this Project, no build step: index.html with a form to log a workout (activity and minutes), '
	+ 'src/workouts.js with the logic (add a workout, total minutes), src/app.js for the page, '
	+ 'src/styles.css, test/workouts.test.js using node:test, and a short README.md. Only write the files.';

// contract-test: direct surface=gui.web assertions=projects.agentic.files-as-code-embeds,projects.agentic.folder-card,projects.agentic.card-opens-project-file,projects.agentic.focus-visible-and-project-link
test('agentic coding in a cloud Project: live code cards in one row, diff cards, folder card, fullscreen, Project link', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(1_800_000);
	requireRealInference('Agentic coding look', BASE_URL);
	const account = getTestAccount();
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	const apiUrl = workflowApiUrl();
	const cliHome = createWorkflowCliHome('agentic-coding-look');
	const projectName = naturalProjectName('Workout log');
	const run = new LookRun(page, testInfo);
	let projectId = '';
	await run.install();

	try {
		// Pairing the CLI also signs this browser in. The Project is created up front so the
		// recording does not depend on the assistant choosing to create it.
		await loginWorkflowCliViaPair(page, apiUrl, cliHome, 'AGENTIC_CODING_LOOK');
		// A cloud Project writes its files through its sandbox, which needs the account's
		// earlier "allowed" upload decision; without it the turn falls back to file tools.
		await allowE2bUpload(page);
		const created = await runWorkflowCliJson(apiUrl, cliHome, ['projects', 'create', projectName,
			'--write-policy', 'apply_and_show', '--personal'], 'create the disposable Project');
		projectId = created.project.project_id;
		expect(projectId).toMatch(/^[a-f0-9-]{36}$/);

		await page.goto(`/projects/${encodeURIComponent(projectId)}`, { waitUntil: 'domcontentloaded' });
		await run.describeProject();
		await page.getByTestId('project-tab-folders').click();
		await page.getByTestId('project-folder-create-menu-button').click();
		await page.getByTestId('project-create-chat').click();
		await page.getByTestId('message-field').click();
		const access = page.getByTestId('message-editor').getByTestId('project-access-chip');
		await expect(access).toBeVisible({ timeout: 30_000 });
		if (await access.getAttribute('data-project-access-mode') === 'read') await access.click();
		await expect(access).toHaveAttribute('data-project-access-mode', 'read_write');
		await run.sendWithTestModel(PROMPT_SETUP);
		const setup = await run.waitForTurn();
		await run.recordChat();
		expect(setup.liveCards, 'new files streamed as live code cards').toBeGreaterThan(0);
		await expectNoFileToolEntries(lastAssistant(page));

		await run.editWithoutNamingProject(apiUrl, projectId, projectName);
	} finally {
		await run.deleteChats();
		if (projectId) {
			await runWorkflowCliJson(apiUrl, cliHome, ['projects', 'delete', projectId, '--confirm', projectId],
				'delete the disposable Project').catch(() => undefined);
		}
		removeWorkflowCliHome(cliHome);
	}
});
