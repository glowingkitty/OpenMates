import { expect, test } from './helpers/cookie-audit';
import { loginToTestAccount } from './helpers/chat-test-helpers';
import { skipIfFeaturesDisabled, skipWithoutCredentials } from './helpers/env-guard';
import { enterTeam, enableLiveFlag, shot, type LiveKind } from './helpers/live-collab';
import { createProject, submitQuickCreate } from './helpers/project-quick-create';
import { setTeamMode } from './helpers/team-quick-context';
import { naturalProjectName } from './helpers/project-names';
import { getTestAccount } from './signup-flow-helpers';

const account = getTestAccount();

test.beforeEach(async ({ page, context }) => {
	test.setTimeout(240_000);
	skipWithoutCredentials(test, account.email, account.password, account.otpKey);
	await skipIfFeaturesDisabled(test, page, ['platform:projects']);
	await enableLiveFlag(context);
	await loginToTestAccount(page);
});

// contract-test: direct surface=gui.web assertions=projects.items.quick-create
test('quick create opens all four Personal file types in their live editors', async ({ page }) => {
	const projectId = await createProject(page, naturalProjectName('Workshop planning'));
	const types: { path: string; kind: LiveKind; name?: string }[] = [
		{ path: '/new', kind: 'document', name: 'Welcome remarks' },
		{ path: '/new/sheet', kind: 'sheet' },
		{ path: '/new/slides', kind: 'slides', name: 'Workshop introduction' },
		{ path: '/new/code', kind: 'code', name: 'venue_schedule.py' },
	];
	for (const { path, kind, name } of types) {
		await page.goto(path, { waitUntil: 'domcontentloaded' });
		await submitQuickCreate(page, kind, name, projectId);
		await expect(page.getByTestId('project-embed-viewer').getByTestId('live-header-status')).toHaveAttribute('data-status', 'saved', { timeout: 30_000 });
		await shot(page, `quick-create-${kind}`);
	}
});

// contract-test: direct surface=gui.web assertions=projects.items.quick-create
test('a phone can switch from Personal to a Team Project and open a named document', async ({ page }) => {
	await skipIfFeaturesDisabled(test, page, ['platform:teams']);
	const teamName = naturalProjectName('Design group');
	await page.getByTestId('profile-container').click();
	await page.getByTestId('settings-teams-item').click();
	await page.getByTestId('team-create-open').click();
	await page.getByTestId('team-name-input').fill(teamName);
	await page.getByTestId('team-create-continue').click();
	const created = page.waitForResponse(response => response.request().method() === 'POST'
		&& new URL(response.url()).pathname === '/v1/teams' && response.ok());
	await page.getByTestId('team-create-submit').click();
	const teamId = (await (await created).json()).team.team_id;
	await enterTeam(page, teamId, teamName);
	const projectName = naturalProjectName('Team workshop');
	const projectId = await createProject(page, projectName);
	await page.getByTestId('profile-container').click();
	await setTeamMode(page, false);
	await page.getByTestId('icon-button-close').click();
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/new/doc', { waitUntil: 'domcontentloaded' });
	const picker = page.getByTestId('quick-create-workspace');
	await expect(picker.locator(`option[value="${teamId}"]`)).toHaveText(teamName, { timeout: 30_000 });
	await picker.selectOption('');
	await picker.selectOption(teamId);
	await expect(page.getByTestId('quick-create-project').locator('option:checked')).toHaveText(projectName);
	await shot(page, 'team-project-selected-on-phone');
	await submitQuickCreate(page, 'document', 'Workshop guide', projectId);
	await expect(page.getByTestId('project-embed-viewer').getByTestId('docs-editor-content')).toBeVisible({ timeout: 30_000 });
	await expect(page.getByTestId('project-embed-viewer').getByTestId('live-header-status')).toHaveAttribute('data-status', 'saved', { timeout: 30_000 });
	await shot(page, 'team-document-editor-on-phone');
});
