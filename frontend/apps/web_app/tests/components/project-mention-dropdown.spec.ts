import {expect, test} from '../helpers/cookie-audit';
import {waitForComponentPreview} from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview
// contract-test: supporting surface=gui.web assertions=projects.focus.mention-activation
test('Project context is selectable before remote files finish loading', async ({page}, testInfo) => {
  await page.setViewportSize({width: 1280, height: 800});
  await page.addInitScript(() => window.addEventListener('preview-mention-selected', event => {
    (window as unknown as {selectedProjectMention: unknown}).selectedProjectMention = (event as CustomEvent).detail;
  }));
  await page.goto('/dev/preview/enter_message/MentionDropdown?chrome=0&theme=light&background=%23dbeafe&width=600&variant=project');
  await waitForComponentPreview(page);
  const dropdown = page.getByTestId('mention-dropdown');
  const project = dropdown.getByRole('option', {name: /Kitchen renovation.*Project context/i});
  const file = dropdown.getByRole('option', {name: /measurements\.md/i});
  await expect(project).toBeVisible();
  await expect(project).toHaveAttribute('aria-selected', 'true');
  await expect(file).toHaveCount(0);
  await testInfo.attach('project-name-before-files', {body: await dropdown.screenshot(), contentType: 'image/png'});
  await page.evaluate(() => window.dispatchEvent(new Event('preview-receive-project-files')));
  await expect(file).toBeVisible();
  await expect(project).toHaveAttribute('aria-selected', 'true');
  await dropdown.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => (window as unknown as {
    selectedProjectMention?: {mentionSyntax: string};
  }).selectedProjectMention?.mentionSyntax)).toMatch(/^@project:[a-f0-9-]+:read_write$/);
  await testInfo.attach('project-and-remote-file', {body: await dropdown.screenshot(), contentType: 'image/png'});
});
