/* eslint-disable @typescript-eslint/no-require-imports -- the command-line helpers expose CommonJS exports. */
import { expect, type Page } from '@playwright/test';
import { pairDirectChatCli } from './direct-chat-cli';
import { EDIT_TOGGLE, type LiveKind } from './live-collab';

const { CLI_DIST, deriveApiUrl } = require('./cli-test-helpers');
const { createWorkflowCliHome, removeWorkflowCliHome, runWorkflowCliJson } = require('./workflow-cli-e2e-helpers');

/**
 * A new Project of the person signed in on `page`. The timeline's Projects view shows Projects but has
 * no control to create one, so the command-line client of the same person creates it, and the view has
 * to show it with its decrypted name. Leaves the page on that view.
 */
export async function createProject(page: Page, name: string): Promise<string> {
	const apiUrl = process.env.PLAYWRIGHT_TEST_API_URL || deriveApiUrl(process.env.PLAYWRIGHT_TEST_BASE_URL || '');
	const home = createWorkflowCliHome('new-project');
	let id: unknown;
	try {
		await pairDirectChatCli(page, apiUrl, home, CLI_DIST);
		const made = await runWorkflowCliJson(apiUrl, home, ['projects', 'create', name, '--write-policy', 'always_ask', '--personal'], name);
		const project = made.project ?? made;
		id = project.project_id ?? project.projectId ?? project.id;
	} finally {
		removeWorkflowCliHome(home);
	}
	if (typeof id !== 'string' || !id) throw new Error('The command-line client gave no id for the new Project');
	await page.goto('/?view=projects');
	await expect(page.getByTestId('tl-projects')).toBeVisible({ timeout: 60_000 });
	await expect(page.locator(`[data-testid="tl-project-tile"][data-project-id="${id}"]`)).toContainText(name, { timeout: 60_000 });
	return id;
}

export async function submitQuickCreate(page: Page, kind: LiveKind, name?: string, projectId?: string) {
	const overlay = page.getByTestId('project-quick-create');
	await expect(overlay).toBeVisible({ timeout: 60_000 });
	await expect(overlay.getByTestId('quick-create-kind')).toHaveValue(kind);
	if (projectId) await expect(overlay.getByTestId('quick-create-project')).toHaveValue(projectId);
	if (name) await overlay.getByTestId('quick-create-name').fill(name);
	const upload = page.waitForResponse(response => response.request().method() === 'POST'
		&& /\/v1\/projects\/[^/]+\/upload-embed$/.test(new URL(response.url()).pathname) && response.ok());
	await overlay.getByTestId('quick-create-submit').click();
	const response = await upload;
	const body = response.request().postDataJSON();
	if (projectId) expect(new URL(response.url()).pathname).toBe(`/v1/projects/${projectId}/upload-embed`);
	expect(body.embed).toMatchObject({ encryption_mode: 'client', is_private: true });
	expect(body.embed.encrypted_content).toBeTruthy();
	expect(body.embed_keys.map((entry: { key_type: string }) => entry.key_type).sort()).toEqual(['master', 'project']);
	if (name) expect(JSON.stringify(body)).not.toContain(name);
	const viewer = page.getByTestId('project-embed-viewer');
	await expect(overlay).toHaveCount(0);
	await expect(viewer).toBeVisible({ timeout: 60_000 });
	await expect(viewer.getByTestId(EDIT_TOGGLE[kind])).toHaveAttribute('data-edit-state', 'save', { timeout: 60_000 });
	await expect(viewer.getByTestId('apps-request-textarea')).toBeEditable();
	return body.embed.embed_id as string;
}
