import { expect, type Page } from '@playwright/test';
import { EDIT_TOGGLE, type LiveKind } from './live-collab';

export async function createProject(page: Page, name: string): Promise<string> {
	await page.goto('/projects');
	await expect(page.getByTestId('projects-page')).toBeVisible({ timeout: 60_000 });
	const created = page.waitForResponse(response => response.request().method() === 'POST'
		&& new URL(response.url()).pathname === '/v1/projects' && response.ok());
	await page.getByTestId('project-input-textarea').fill(name);
	await page.getByTestId('project-input-submit').click();
	await page.getByTestId('project-write-policy-always-ask').check();
	await page.getByTestId('project-write-policy-confirm').click();
	const { project } = await (await created).json();
	await expect(page.getByTestId('project-workspace-header')).toContainText(name);
	return project.project_id;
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
