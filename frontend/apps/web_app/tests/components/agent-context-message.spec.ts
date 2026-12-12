import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview
const PREVIEW = '/dev/preview/AgentContextMessage?chrome=0&theme=light&background=%23dbeafe';
test.use({ trace: 'retain-on-failure' });

// contract-test: supporting surface=gui.web assertions=app-memories.transparency.loaded-set,app-memories.definition.context-documents
test('counts whole guides and expands exact bodies with keyboard on mobile', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${PREVIEW}&width=350`);
  await waitForComponentPreview(page);
  const card = page.getByTestId('agent-context-message');
  const details = page.getByTestId('assistant-activity-group');
  await expect(details.getByTestId('assistant-activity-toggle')).toContainText('2');
  await expect(page.getByTestId('applied-memory-body').first()).toBeHidden();
  await details.getByTestId('assistant-activity-toggle').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('loaded-memory-pill')).toHaveCount(2);
  await expect(page.getByTestId('loaded-memory-pill').first()).toContainText('Python best practices');
  await expect(page.getByTestId('applied-memory-body').first()).toBeHidden();
  await page.getByTestId('loaded-memory-pill').first().focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('applied-memory')).toHaveCount(2);
  await expect(page.getByTestId('applied-memory-body').first()).toHaveText('- Preserve task cancellation.\n- Release resources with context managers.');
  await expect(page.getByTestId('applied-rule-revision').first()).toContainText('b'.repeat(64));
  await expect(card).toContainText('App-provided');
  await expect(card).toContainText('Project');
  await expect(card).not.toContainText('[T:');
  expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await testInfo.attach('loaded-rule-guides-mobile', { body: await card.screenshot(), contentType: 'image/png' });
  await details.getByTestId('assistant-activity-toggle').click();
  await expect(page.getByTestId('applied-memory-body').first()).toBeHidden();
});

// contract-test: supporting surface=gui.web assertions=chats.direction.reviewed-correction
test('shows the truthful sent notice and exact delivered correction only on expansion', async ({ page }, testInfo) => {
  await page.goto(`${PREVIEW}&variant=correction&width=700`);
  await waitForComponentPreview(page);
  const details = page.getByTestId('direction-correction-details');
  await expect(details.locator('summary')).toHaveText('Chat is drifting too far away from the goals. Correction instruction was sent.');
  await expect(page.getByTestId('direction-correction-instruction')).toBeHidden();
  await details.locator('summary').click();
  await expect(page.getByTestId('direction-correction-instruction')).toHaveText('Return to the approved signup accessibility fix. Keep the related screen-reader discovery; leave the unrelated dashboard redesign for a separate task.');
  await testInfo.attach('delivered-correction-expanded', { body: await details.screenshot(), contentType: 'image/png' });
});

// contract-test: supporting surface=gui.web assertions=focus-modes.project-recommendation-catalog
test('never renders a separate authoring block for recommendation history receipts', async ({ page }) => {
  for (const variant of ['focus', 'recommendations']) {
    await page.goto(`${PREVIEW}&variant=${variant}&width=350`);
    await waitForComponentPreview(page);
    await expect(page.getByTestId('agent-context-message')).toHaveCount(0);
    await expect(page.getByText('Suggested Project improvements')).toHaveCount(0);
    await expect(page.getByTestId('project-authoring-action')).toHaveCount(0);
    await expect(page.getByTestId('project-authoring-job')).toHaveCount(0);
  }
});

// contract-test: supporting surface=gui.web assertions=app-memories.compatibility.legacy-documents
test('renders historical Rule receipts as Memories without rewriting their contents', async ({ page }) => {
  await page.goto(`${PREVIEW}&variant=legacy&width=350`);
  await waitForComponentPreview(page);
  const details = page.getByTestId('loaded-rules-details');
  await expect(details.locator('summary')).toHaveText('Loaded 2 memories.');
  await details.locator('summary').click();
  await expect(page.getByTestId('applied-rule-body').first()).toHaveText('- Preserve task cancellation.\n- Release resources with context managers.');
});
