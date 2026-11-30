/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Post-update check that Projects and Tasks are visible and usable for a signed-in
 * production account. Runs only from the production update flow
 * (PROD_POST_UPDATE_PROJECTS_TASKS=1, labelled gift-card account in
 * OPENMATES_TEST_ACCOUNT_1_*); it creates one Project and one Task through the
 * real UI and checks both survive a reload. The account is deleted afterwards.
 */
export {};
const { expect, test } = require('@playwright/test');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { createSignupLogger, createStepScreenshotter, getE2EDebugUrl } = require('./signup-flow-helpers');

const ENABLED = process.env.PROD_POST_UPDATE_PROJECTS_TASKS === '1';

test.describe('production post-update: Projects and Tasks', () => {
	// contract-test: supporting surface=gui.web assertions=tasks.lifecycle.visible
	test('a signed-in account creates a Project and a Task that persist', async ({ page }) => {
		test.skip(!ENABLED, 'production post-update check only');
		test.setTimeout(240_000);
		const log = createSignupLogger('PROD_PROJECTS_TASKS');
		const screenshot = createStepScreenshotter(log);
		const projectName = 'Garden planner';
		const taskTitle = 'Water the tomato plants on Friday';

		await page.goto(getE2EDebugUrl('/'), { waitUntil: 'domcontentloaded' });
		await loginToTestAccount(page, log, screenshot);

		await page.goto(getE2EDebugUrl('/projects'), { waitUntil: 'domcontentloaded' });
		const nameInput = page.getByTestId('project-name-input').or(page.getByPlaceholder(/Name a new project/i)).first();
		await expect(nameInput, 'Projects page is visible in production').toBeVisible({ timeout: 60_000 });
		await screenshot(page, 'projects-page');
		await nameInput.fill(projectName);
		await nameInput.press('Enter');
		// New Projects ask once how OpenMates may write files; take the recommended choice.
		await page.getByTestId('project-write-policy-apply-and-show').check();
		await page.getByRole('button', { name: 'Create project' }).click();
		const projectCard = page.getByTestId('project-card').filter({ hasText: projectName }).first();
		// A new Project opens straight into its workspace, titled with the Project name.
		await expect(page.getByText(projectName, { exact: true }).first(), 'the new Project opens')
			.toBeVisible({ timeout: 60_000 });
		await expect(page.getByText('Checks could not be loaded.'), 'the Project Checks load').toHaveCount(0, { timeout: 15_000 });
		await screenshot(page, 'project-created');

		await page.goto(getE2EDebugUrl('/#tasks'), { waitUntil: 'domcontentloaded' });
		await expect(page.getByTestId('tasks-page'), 'Tasks page is visible in production').toBeVisible({ timeout: 60_000 });
		// /tasks uses the workspace composer; the separate form belongs to compact project views.
		const workspaceInput = page.getByTestId('task-workspace-input');
		if (!(await workspaceInput.isVisible())) await page.getByText('Click to add or update tasks').click();
		await workspaceInput.fill(taskTitle);
		await page.getByTestId('task-workspace-submit').click();
		const card = page.getByTestId('task-card').filter({ hasText: taskTitle }).first();
		await expect(card, 'the new Task appears on the board').toBeVisible({ timeout: 60_000 });
		await screenshot(page, 'task-created');

		await page.reload({ waitUntil: 'domcontentloaded' });
		await expect(page.getByTestId('task-card').filter({ hasText: taskTitle }).first(), 'the Task survives a reload')
			.toBeVisible({ timeout: 60_000 });
		await page.goto(getE2EDebugUrl('/projects'), { waitUntil: 'domcontentloaded' });
		await expect(projectCard.or(page.getByText(projectName, { exact: true })).first(), 'the Project survives a reload')
			.toBeVisible({ timeout: 60_000 });
		await screenshot(page, 'after-reload');
	});
});
