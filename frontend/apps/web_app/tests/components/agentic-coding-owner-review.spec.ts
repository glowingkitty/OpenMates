// playwright-account: not_required reason=isolated_component_preview
/**
 * Owner review set (6 Dec) for the agentic coding look: every visual change not yet approved, as
 * before/after /dev/preview pages with realistic data, plus the proposed use of the Projects
 * workspace folder preview for replies with more than 5 files. Each page is screenshotted for review.
 */
import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// CI warm-up visits the first preview route named here; it must be a component page, not the compare page.
const WARMUP_ROUTE = '/dev/preview/projects/ProjectFolderPreview';

const url = (path: string, variant?: string) => {
  const query = new URLSearchParams({ theme: 'light', width: '1280', chrome: '0' });
  if (variant) query.set('variant', variant);
  return `/dev/preview/${path}?${query}`;
};

const pages: { name: string; path: string; variant?: string; visible: string }[] = [
  { name: 'folder-workspace-today', path: 'projects/ProjectFolderPreview', visible: 'src' },
  { name: 'folder-chat-reply-proposal', path: 'projects/ProjectFolderPreview', variant: 'chatReplyProposal', visible: 'Workout log' },
  { name: 'diff-card-before', path: 'embeds/code/CodeEmbedPreview', variant: 'diffCardBefore', visible: 'const row17 = 17;' },
  { name: 'diff-card-after', path: 'embeds/code/CodeEmbedPreview', variant: 'diffCard', visible: 'const row17 = 17;' },
  { name: 'diff-fullscreen-before', path: 'embeds/code/CodeEmbedFullscreen', variant: 'diffBeforeRawText', visible: 'const row17 = 17;' },
  { name: 'diff-fullscreen-after', path: 'embeds/code/CodeEmbedFullscreen', variant: 'diffFullFile', visible: 'const row30 = 30;' },
  { name: 'open-in-project-before', path: 'embeds/code/CodeEmbedFullscreen', variant: 'chatProjectFileBefore', visible: 'searchQuery' },
  { name: 'open-in-project-after', path: 'embeds/code/CodeEmbedFullscreen', variant: 'chatProjectFile', visible: 'Open in Project' },
  { name: 'activity-row-project-focus', path: 'AssistantActivityGroup', variant: 'projectCodingReply', visible: 'Workout log' },
];

for (const item of pages) {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card,projects.agentic.files-as-code-embeds,projects.agentic.card-opens-project-file,projects.agentic.focus-visible-and-project-link
  test(`owner review: ${item.name}`, async ({ page }, info) => {
    await page.goto(url(item.path, item.variant));
    await waitForComponentPreview(page);
    await expect(page.getByText(item.visible).first()).toBeVisible();
    await info.attach(item.name, { body: await page.screenshot(), contentType: 'image/png' });
  });
}

// contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
test('the workspace folder tile is the shared folder preview, unchanged', async ({ page }) => {
  await page.goto(`${WARMUP_ROUTE}?chrome=0&theme=light&width=1280`);
  await waitForComponentPreview(page);
  await expect(page.getByTestId('project-folder-child')).toHaveCount(3);
  await expect(page.getByText('+ 1 more files & folders')).toBeVisible();
});

// contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
test('owner review: folder tile with 5 entries instead of 3 (compare page)', async ({ page }, info) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1400, height: 700 });
  // Load each side on its own first: Vite's dev server optimizes the After page's dependencies on
  // first use and reloads open pages, which turned the compare page into a 500 mid-test.
  for (const side of ['projects/ProjectFolderPreview', 'ui-proposals/project-folder-five-rows/After']) {
    await page.goto(url(side, 'chatReplyProposal'));
    await waitForComponentPreview(page);
  }
  await info.attach('folder-five-rows-after-alone', { body: await page.screenshot(), contentType: 'image/png' });
  const before = page.frameLocator('[data-testid="ui-compare-before"] iframe');
  const after = page.frameLocator('[data-testid="ui-compare-after"] iframe');
  // CI serves the compare page from the Vite dev server, whose SSR can answer one of the two iframes
  // that load at the same moment with a 500 (seen on either side; the deployed build serves both).
  // Reload only a side that did not become ready, one at a time.
  const response = await page.goto('/dev/preview/compare/project-folder-five-rows');
  expect(response?.status(), 'compare page loads').toBeLessThan(400);
  let attempt = 0;
  for (const [name, frame] of [['Before', before], ['After', after]] as const) {
    await expect(async () => {
      const ready = await frame.getByTestId('component-preview-canvas')
        .getAttribute('data-preview-ready', { timeout: 15_000 }).catch(() => null);
      if (ready === 'true') return;
      attempt += 1;
      const element = await page.locator(`iframe[title="${name}"]`).elementHandle();
      const content = await element?.contentFrame();
      const src = await element?.getAttribute('src');
      if (content && src) await content.goto(new URL(src, page.url()).toString());
      throw new Error(`${name} side not ready yet`);
    }).toPass({ timeout: 90_000 });
  }
  info.annotations.push({ type: 'compare-page-attempts', description: String(attempt) });
  await expect(before.getByTestId('project-folder-child')).toHaveCount(3);
  await expect(before.getByText('+ 4 more files & folders')).toBeVisible();
  await expect(after.getByTestId('project-folder-child')).toHaveCount(5);
  await expect(after.getByText('+ 2 more files & folders')).toBeVisible();
  // The fifth row and the "+ N more" line stay inside the card.
  const inside = await after.getByTestId('embed-preview').evaluate((card) => {
    const box = card.getBoundingClientRect();
    const more = card.querySelector('.folder-more-row')?.getBoundingClientRect();
    return !!more && more.bottom <= box.bottom;
  });
  expect(inside).toBe(true);
  await info.attach('folder-five-rows-compare', { body: await page.getByTestId('ui-compare').screenshot(), contentType: 'image/png' });
});
