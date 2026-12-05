// playwright-account: not_required reason=isolated_component_preview
import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

const PREVIEW = '/dev/preview/embeds/projects/ChatProjectFolderCard';

async function open(page: import('@playwright/test').Page, width: number, variant = '') {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`${PREVIEW}?chrome=0&width=${width}${variant ? `&variant=${variant}` : ''}`);
  await waitForComponentPreview(page);
}

for (const width of [1280, 390]) {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card
  test(`seven Project files collapse into one folder card with new and changed markers at ${width}px`, async ({ page }, testInfo) => {
    await open(page, width);
    await expect(page.getByTestId('chat-project-folder-card')).toBeVisible();
    await expect(page.getByTestId('chat-project-folder-card-title')).toHaveText('7 files');
    const entries = page.getByTestId('chat-project-folder-card-file');
    await expect(entries).toHaveCount(7);
    const states = await page.getByTestId('chat-project-folder-card-file-state').allTextContents();
    expect(states.filter((state) => state === 'new')).toHaveLength(4);
    expect(states.filter((state) => state === 'changed')).toHaveLength(3);
    await expect(page.getByTestId('chat-project-folder-card-live')).toHaveCount(0);
    await testInfo.attach(`project-folder-card-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card

  test(`a still streaming file stays a live code card next to the folder at ${width}px`, async ({ page }, testInfo) => {
    await open(page, width, 'streaming');
    await expect(page.getByTestId('chat-project-folder-card-file')).toHaveCount(6);
    await expect(page.getByTestId('chat-project-folder-card-live')).toHaveCount(1);
    await expect(page.getByTestId('chat-project-folder-card-title')).toHaveText('6 files');
    const folder = await page.getByTestId('chat-project-folder-card').boundingBox();
    const liveBox = await page.getByTestId('chat-project-folder-card-live').boundingBox();
    expect(folder && liveBox).toBeTruthy();
    // One horizontal row: folder card on the left, live card to its right, never below it.
    expect(liveBox!.x).toBeGreaterThanOrEqual(folder!.x + folder!.width - 1);
    expect(Math.abs(liveBox!.y - folder!.y)).toBeLessThan(40);
    await testInfo.attach(`project-folder-card-streaming-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  });
}

// contract-test: supporting surface=gui.web assertions=projects.agentic.folder-card

test('clicking a file entry asks to open that file', async ({ page }) => {
  await open(page, 1280);
  await page.evaluate(() => {
    (window as unknown as { __opened: number }).__opened = 0;
    window.addEventListener('chat-project-folder-card-open', () => { (window as unknown as { __opened: number }).__opened += 1; });
  });
  await page.getByTestId('chat-project-folder-card-file').first().click();
  expect(await page.evaluate(() => (window as unknown as { __opened: number }).__opened)).toBe(1);
});
