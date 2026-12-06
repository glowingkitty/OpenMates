// playwright-account: not_required reason=isolated_component_preview
import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

const url = (component: string, variant: string) => {
  const query = new URLSearchParams({ variant, theme: 'light', width: '1280', chrome: '0' });
  return `/dev/preview/embeds/code/${component}?${query}`;
};

for (const variant of ['diffCard', 'diffCardStreaming']) {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  test(`diff card shows the real file around the change, not raw diff (${variant})`, async ({ page }, info) => {
    await page.goto(url('CodeEmbedPreview', variant));
    await waitForComponentPreview(page);
    const view = page.getByTestId('code-preview-diff');
    await expect(view).toBeVisible();
    const text = await view.innerText();
    expect(text).not.toContain('@@');
    expect(text).toContain('const row17 = 17;');
    expect(text).not.toMatch(/^[+-]const/m);
    await expect(view.locator('[data-kind="added"]').first()).toBeVisible();
    await expect(view.locator('[data-kind="removed"]').first()).toBeVisible();
    await expect(page.getByText('Diff', { exact: true })).toHaveCount(0);
    await info.attach(`diff-card-${variant}`, { body: await page.screenshot(), contentType: 'image/png' });
  });
}

// contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
test('diff fullscreen shows the full file with the changes marked', async ({ page }, info) => {
  await page.goto(url('CodeEmbedFullscreen', 'diffFullFile'));
  await waitForComponentPreview(page);
  const view = page.getByTestId('code-fullscreen-diff');
  await expect(view).toBeVisible();
  await expect(view.locator('[data-kind="added"]')).toHaveCount(2);
  await expect(view.locator('[data-kind="removed"]')).toHaveCount(2);
  await expect(view).toContainText('const row30 = 30;');
  expect(await view.innerText()).not.toContain('@@');
  await expect(page.getByTestId('embed-top-bar').getByTestId('embed-open-in-project')).toBeVisible();
  // An edit is not a program: no "Run code" on a diff.
  await expect(page.getByRole('button', { name: 'Run code' })).toHaveCount(0);
  await info.attach('diff-fullscreen-full-file', { body: await page.screenshot(), contentType: 'image/png' });
});

// contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
test('diff fullscreen falls back to the hunks in the same file style', async ({ page }, info) => {
  await page.goto(url('CodeEmbedFullscreen', 'diffHunksOnly'));
  await waitForComponentPreview(page);
  const view = page.getByTestId('code-fullscreen-diff');
  await expect(view.locator('[data-kind="added"]')).toHaveCount(2);
  expect(await view.innerText()).not.toContain('@@');
  await info.attach('diff-fullscreen-hunks-only', { body: await page.screenshot(), contentType: 'image/png' });
});
