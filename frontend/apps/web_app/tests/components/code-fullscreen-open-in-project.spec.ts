// playwright-account: not_required reason=isolated_component_preview
import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';
import { openInProjectControl } from '../helpers/open-in-project';

for (const width of [1280, 390]) {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds,projects.agentic.card-opens-project-file
  test(`code fullscreen of a chat Project file links to the Project at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const query = new URLSearchParams({
      variant: 'chatProjectFile', theme: 'light', background: '#dbeafe', width: String(width), chrome: '0',
    });
    await page.goto(`/dev/preview/embeds/code/CodeEmbedFullscreen?${query}`);
    await waitForComponentPreview(page);
    const bar = page.getByTestId('embed-top-bar');
    // Wide: a round Projects-icon button beside More and Close; narrow: an entry in More.
    await expect(bar.getByTestId('embed-open-in-project')).toHaveCount(width >= 560 ? 1 : 0);
    const link = await openInProjectControl(page);
    if (width >= 560) await expect(link).toHaveAccessibleName('Open in Project');
    else await expect(link).toContainText('Open in Project');
    await info.attach(`open-in-project-link-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await link.click();
    await expect.poll(() => page.evaluate(() => window.location.hash))
      .toBe('#project-id=preview-project&project-file=web-app%2Fsrc%2FApp.tsx');
  });
}

// contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds,projects.agentic.card-opens-project-file
test('code fullscreen without a Project link shows no Open in Project action', async ({ page }) => {
  const query = new URLSearchParams({ variant: 'singleEmbed', theme: 'light', width: '1280', chrome: '0' });
  await page.goto(`/dev/preview/embeds/code/CodeEmbedFullscreen?${query}`);
  await waitForComponentPreview(page);
  await expect(page.getByTestId('code-fullscreen-code')).toBeVisible();
  await expect(page.getByTestId('embed-open-in-project')).toHaveCount(0);
});
