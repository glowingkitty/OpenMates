import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview
for (const width of [390, 1280]) {
  // contract-test: supporting surface=gui.web assertions=projects.items.quick-create
  test(`file creation controls fit and switch destination at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(() => window.addEventListener('preview-quick-create-closed', () => {
      document.documentElement.dataset.quickCreateClosed = 'true';
    }));
    await page.goto(`/dev/preview/projects/ProjectQuickCreate?chrome=0&theme=light&background=%23dbeafe&width=${width}`);
    await waitForComponentPreview(page);
    const dialog = page.getByRole('dialog', { name: 'Create a file' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId('quick-create-kind')).toHaveValue('sheet');
    await expect(dialog.getByTestId('quick-create-project')).toHaveValue('personal-plans');
    await dialog.getByTestId('quick-create-workspace').selectOption({ label: 'Design team' });
    await expect(dialog.getByTestId('quick-create-project')).toHaveValue('team-plans');
    await dialog.getByTestId('quick-create-kind').selectOption('code');
    await expect(dialog.getByTestId('quick-create-name')).toHaveAttribute('placeholder', 'untitled.py');
    await dialog.getByTestId('quick-create-name').fill('schedule.py');
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await testInfo.attach(`team-code-create-${width}`, { body: await dialog.screenshot(), contentType: 'image/png' });
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('data-quick-create-closed', 'true');
  });
}

// contract-test: supporting surface=gui.web assertions=projects.items.embed-follow-up
test('a Project file suggestion shows its name, type and destination', async ({ page }, testInfo) => {
  await page.addInitScript(() => window.addEventListener('preview-project-embed-selected', event => {
    document.documentElement.dataset.selectedEmbed = (event as CustomEvent<string>).detail;
  }));
  await page.goto('/dev/preview/ProjectEmbedSuggestionCards?chrome=0&theme=dark&width=390');
  await waitForComponentPreview(page);
  const card = page.getByTestId('project-embed-search-result');
  await expect(card).toContainText('Workshop budget');
  await expect(card).toContainText('Sheet · Workshop planning');
  await card.click();
  await expect(page.locator('html')).toHaveAttribute('data-selected-embed', 'budget-sheet');
  await testInfo.attach('project-search-sheet', { body: await card.screenshot(), contentType: 'image/png' });
});
