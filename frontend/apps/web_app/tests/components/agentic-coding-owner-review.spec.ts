// playwright-account: not_required reason=isolated_component_preview
/**
 * Owner review set (6 Dec) for the agentic coding look: every visual change not yet approved, as
 * before/after /dev/preview pages with realistic data, plus the proposed use of the Projects
 * workspace folder preview for replies with more than 5 files. Each page is screenshotted for review.
 */
import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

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
  await page.goto(url('projects/ProjectFolderPreview'));
  await waitForComponentPreview(page);
  await expect(page.getByTestId('project-folder-child')).toHaveCount(3);
  await expect(page.getByText('+ 1 more files & folders')).toBeVisible();
});
