import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview
const MEMORY_ENTRY = '/dev/preview/settings/MemoryEntryPage?chrome=0&theme=light&background=%23dbeafe';

for (const { viewport, frame } of [{ viewport: 390, frame: 350 }, { viewport: 1280, frame: 650 }]) {
  // contract-test: supporting surface=gui.web assertions=app-memories.load-modes
  test(`shows the default and both opt-outs in Memory settings at ${viewport}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: viewport, height: 900 });
    await page.goto(`${MEMORY_ENTRY}&width=${frame}`);
    await waitForComponentPreview(page, 75_000);
    const mode = page.getByRole('combobox', { name: 'When to include this memory' });
    await expect(mode).toHaveValue('auto_include');
    await expect(mode.locator('option')).toHaveText(['Include automatically', 'Always ask', 'Only when I mention it']);
    await mode.scrollIntoViewIfNeeded();
    await expect(mode).toBeInViewport();
    const bounds = await mode.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport);
    await testInfo.attach(`memory-include-setting-${viewport}`, { body: await page.screenshot(), contentType: 'image/png' });

    await mode.selectOption('ask_first');
    await expect(mode).toHaveValue('ask_first');
    await mode.selectOption('mention_only');
    await expect(mode).toHaveValue('mention_only');

    await page.goto(`${MEMORY_ENTRY}&variant=edit&width=${frame}`);
    await waitForComponentPreview(page, 75_000);
    await expect(mode).toHaveValue('ask_first');
  });
}
