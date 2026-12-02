import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview
const preview = (width: number, variant: string) =>
  `/dev/preview/projects/ProjectsPage?theme=light&background=%23f3f3f3&width=${width}&chrome=0&variant=${variant}`;

// contract-test: supporting surface=gui.web assertions=contracts.project.encrypted-embed
test('shows searchable Specification entries in the Files grid and list', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(preview(1440, 'specificationFiles'));
  await waitForComponentPreview(page);

  const specification = page.getByTestId('project-specification-release-checklist');
  await expect(specification).toHaveCount(0);
  await page.getByTestId('project-tab-folders').click();
  await expect(page.getByTestId('project-files-location')).toHaveText('Cloud');
  const browser = page.getByTestId('project-browser-list');
  await expect(browser.getByText('architecture.pdf').first()).toBeVisible();
  await expect(specification).toContainText('Release checklist');
  await expect(specification).toContainText('Revision 3');
  await testInfo.attach('files-specification-grid', { body: await browser.screenshot(), contentType: 'image/png' });

  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(specification).toHaveRole('button');
  await page.getByTestId('project-folder-search').fill('Release checklist');
  await expect(page.getByTestId('project-search-result').getByTestId('project-specification-release-checklist')).toBeVisible();
  await expect(browser.getByText('architecture.pdf')).toHaveCount(0);
  await testInfo.attach('files-specification-search', { body: await browser.screenshot(), contentType: 'image/png' });
});

// contract-test: supporting surface=gui.web assertions=contracts.project.encrypted-embed
test('shows Specification files in the connected source root', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(preview(1440, 'remoteSpecificationFiles'));
  await waitForComponentPreview(page);
  await expect(page.getByTestId('project-files-location')).toHaveText('OpenMates repository');
  const files = page.getByTestId('project-remote-directory-results');
  await expect(files.getByTestId('project-remote-entry').filter({ hasText: 'architecture.pdf' }).first()).toBeVisible();
  await expect(files.getByTestId('project-specification-release-checklist')).toBeVisible();
  const panel = page.getByTestId('project-folders-panel');
  await testInfo.attach('files-specification-connected', { body: await panel.screenshot(), contentType: 'image/png' });
});

// contract-test: supporting surface=gui.web assertions=projects.files.search-result-lifecycle
test('scoped result shows the lower-bound match count and top locations', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dev/preview/embeds/projects/ProjectReferenceEmbedPreview?chrome=0&width=390&variant=scopedSearch');
  await waitForComponentPreview(page);
  const preview = page.getByTestId('project-reference-preview');
  await expect(preview).toContainText('“README” in OpenMates');
  await expect(preview).toContainText('reports · At least 21 matches');
  const hits = preview.getByTestId('project-reference-hit');
  await expect(hits).toHaveCount(2);
  await expect(hits.first()).toContainText('README.md');
  await expect(hits.first()).toContainText('L12');
  await expect(hits.nth(1)).toContainText('reports/architecture.md');
  await testInfo.attach('scoped-project-search', { body: await preview.screenshot(), contentType: 'image/png' });
});

// contract-test: supporting surface=gui.web assertions=projects.creation.machine-folder
test('location choices show only available destinations and default to the first machine', async ({ page }, testInfo) => {
  await page.addInitScript(() => window.addEventListener('preview-project-location', (event) => {
    document.documentElement.dataset.chosenProjectLocation = (event as CustomEvent<string>).detail;
  }));
  const notice = '/dev/preview/projects/ProjectCreationLocationNotice?chrome=0';
  const select = page.getByTestId('project-creation-destination');
  const countdown = page.getByTestId('project-creation-countdown');
  await page.goto(notice);
  await waitForComponentPreview(page);
  await expect(page.getByRole('status').getByText('Creating in the cloud')).toBeVisible();
  await expect(select).toHaveCount(0);
  await expect(countdown).toHaveCount(0);

  await page.goto(`${notice}&variant=online`);
  await waitForComponentPreview(page);
  await expect(select).toHaveValue('desktop');
  await expect(select.locator('option')).toHaveText(["Marco's Mac", 'Cloud']);
  await expect(countdown).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-chosen-project-location', 'desktop', { timeout: 8_000 });

  await page.goto(`${notice}&variant=several`);
  await waitForComponentPreview(page);
  await expect(select).toHaveValue('laptop');
  await expect(select.locator('option')).toHaveText(['Studio laptop', "Marco's Mac", 'Cloud']);
  await testInfo.attach('project-creation-location', {
    body: await page.getByTestId('project-creation-location').screenshot(),
    contentType: 'image/png',
  });
  await select.selectOption('cloud');
  await page.getByTestId('project-create-at-location').click();
  await expect(page.locator('html')).toHaveAttribute('data-chosen-project-location', 'cloud');
});

// contract-test: supporting surface=gui.web assertions=projects.files.search-result-lifecycle
test('document search previews show paragraph and spreadsheet cell locations', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dev/preview/embeds/projects/ProjectReferenceEmbedPreview?chrome=0&width=390&variant=documentLocations');
  await waitForComponentPreview(page);
  const preview = page.getByTestId('project-reference-preview');
  await expect(preview).toContainText('“Quarterly revenue” in OpenMates');
  await expect(preview).toContainText('2 matches');
  await expect(preview.getByTestId('project-reference-hit')).toHaveText([
    /reports\/quarterly\.html\s*Paragraph 2/,
    /reports\/quarterly\.md\s*Cell B1/,
  ]);
  await testInfo.attach('project-search-document-locations', { body: await preview.screenshot(), contentType: 'image/png' });
});

// contract-test: supporting surface=gui.web assertions=projects.files.search-result-lifecycle
test('empty search and offline read show what to do without inventing file hits', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const component = '/dev/preview/embeds/projects/ProjectReferenceEmbedPreview?chrome=0&width=390';
  const preview = page.getByTestId('project-reference-preview');
  await page.goto(`${component}&variant=noMatches`);
  await waitForComponentPreview(page);
  await expect(preview).toContainText('“Budget” in Recipe Manager');
  await expect(preview).toContainText('reports · 0 matches');
  await expect(preview.getByTestId('project-reference-hit')).toHaveCount(0);
  await page.goto(`${component}&variant=remoteOffline`);
  await waitForComponentPreview(page);
  await expect(preview).toContainText('reports/budget.md');
  await expect(preview).toContainText('Reconnect the Project machine and retry.');
  await expect(preview.getByTestId('project-reference-hit')).toHaveCount(0);
  await testInfo.attach('project-file-reconnect', { body: await preview.screenshot(), contentType: 'image/png' });
});
