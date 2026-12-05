// playwright-account: not_required reason=isolated_component_preview
import type { Page } from '@playwright/test';
import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

const projectId = 'preview-project';
const embedId = 'preview-project-code';
const projectRequest = '**/v1/projects/preview-project';

async function announceRevision(page: Page, detail: { projectId: string; embedId: string; revision: number }) {
  await page.evaluate(async (revision) => {
    window.dispatchEvent(new CustomEvent('preview-project-file-frame', { detail: {
      type: 'embed_revision_committed',
      payload: {
        source: 'project_sandbox', kind: 'update',
        project_id: revision.projectId, embed_id: revision.embedId, current_revision: revision.revision,
      },
    } }));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }, detail);
}

for (const width of [1280, 390]) {
  // contract-test: supporting surface=gui.web assertions=projects.files.hosted-ciphertext-commit
  test(`checks the current Project revision and preserves an open code draft at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const query = new URLSearchParams({
      variant: 'revisionInProject', theme: 'light', background: '#dbeafe', width: String(width), chrome: '0',
    });
    let projectReads = 0;
    await page.route(projectRequest, route => {
      const headers = {
        'access-control-allow-origin': new URL(page.url()).origin,
        'access-control-allow-credentials': 'true',
        'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'GET, OPTIONS',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      projectReads++;
      return route.fulfill({ status: 403, headers, json: { detail: 'Project access revoked' } });
    });
    await page.goto(`/dev/preview/embeds/code/CodeEmbedFullscreen?${query}`);
    await waitForComponentPreview(page);
    const viewer = page.getByTestId('code-fullscreen-code');
    await expect(viewer).toContainText('def greet(name)');

    await announceRevision(page, { projectId: 'another-project', embedId, revision: 2 });
    await announceRevision(page, { projectId, embedId: 'another-file', revision: 2 });
    expect(projectReads).toBe(0);

    const denied = page.waitForResponse(response =>
      response.request().method() === 'GET' && response.url().endsWith('/v1/projects/preview-project'));
    await announceRevision(page, { projectId, embedId, revision: 2 });
    expect((await denied).status()).toBe(403);
    await expect(viewer).toContainText('def greet(name)');
    await info.attach(`code-viewer-access-denied-${width}`, { body: await page.screenshot(), contentType: 'image/png' });

    const edit = page.getByTestId('code-edit-button');
    await edit.click();
    const editor = page.getByTestId('code-editor-textarea');
    const draft = 'def greet(name):\n    return f"Welcome, {name}!"\n';
    await editor.fill(draft);
    await expect(page.getByTestId('code-editor')).toHaveAttribute('data-dirty', 'true');
    await announceRevision(page, { projectId, embedId, revision: 3 });
    await expect(editor).toHaveValue(draft);
    expect(projectReads).toBe(1);
    await info.attach(`code-draft-preserved-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  });
}
