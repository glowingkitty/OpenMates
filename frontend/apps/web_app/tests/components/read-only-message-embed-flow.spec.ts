import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview
for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
  for (const variant of ['emailBeforeList', 'emailInsideList']) {
    // contract-test: supporting surface=gui.web assertions=chats.rendering.embed-prose-flow
    test(`${variant} preserves list and email flow at ${viewport.width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      const width = viewport.width > 400 ? 630 : 350;
      await page.goto(`/dev/preview/ReadOnlyMessage?theme=light&background=%23dbeafe&width=${width}&chrome=0&variant=${variant}`);
      await waitForComponentPreview(page);
      const message = page.getByTestId('message-content');
      try {
        const card = message.getByTestId('embed-preview');
        await expect(card).toContainText('Kitchen tap repair');
        const list = message.locator('.ProseMirror > ol'); // playwright-determinism: allow (editor-generated list has no test id)
        const items = list.locator(':scope > li');
        await expect(items).toHaveCount(2);
        await expect(items.nth(1)).toHaveText('Check whether the tap needs a new washer.');
        const firstItem = items.first();
        const link = firstItem.getByRole('link', { name: 'reminder', exact: true });
        await expect(link).toHaveAttribute('href', /^#(?:settings|message)/);
        await expect(link).toHaveCSS('display', 'inline');
        const before = firstItem.locator(':scope > p').first();
        await expect(before).toContainText('Set a reminder to follow up.');
        const after = variant === 'emailInsideList'
          ? firstItem.getByText('Review it before sending.', { exact: true })
          : before;
        await expect(after).toBeVisible();
        if (variant === 'emailInsideList') {
          await expect(firstItem.getByTestId('embed-preview')).toHaveCount(1);
          const mention = before.getByTestId('project-mention-link');
          await expect(mention.getByText('Read', { exact: true })).toBeVisible();
          await expect(mention).toHaveCSS('display', /inline/);
        }
        await expect.poll(async () => {
          const [cardBox, beforeBox, afterBox, secondBox] = await Promise.all([
            card.boundingBox(), before.boundingBox(), after.boundingBox(), items.nth(1).boundingBox(),
          ]);
          if (!cardBox || !beforeBox || !afterBox || !secondBox) return false;
          const followingGap = afterBox.y - (cardBox.y + cardBox.height);
          return followingGap >= -1
            && (variant !== 'emailInsideList' || (
              beforeBox.y + beforeBox.height <= cardBox.y + 1 && followingGap <= 24
            ))
            && afterBox.y + afterBox.height <= secondBox.y + 1;
        }, { message: 'Embed and prose occupy separate vertical space in source order' }).toBe(true);
      } finally {
        await testInfo.attach(`${variant}-${viewport.width}`, {
          body: await message.screenshot(), contentType: 'image/png',
        });
      }
    });
  }
}

// contract-test: supporting surface=gui.web assertions=chats.rendering.embed-prose-flow
test('a visual transform does not shorten the large card’s layout slot', async ({ page }) => {
  await page.addInitScript(() => {
    const style = document.createElement('style');
    style.textContent = '[data-testid="message-content"] { transform: scale(0.75); transform-origin: top left; }';
    document.addEventListener('DOMContentLoaded', () => document.head.append(style), { once: true });
  });
  await page.goto('/dev/preview/ReadOnlyMessage?theme=light&background=%23dbeafe&width=630&chrome=0&variant=emailBeforeList');
  await waitForComponentPreview(page);
  const message = page.getByTestId('message-content');
  const card = message.getByTestId('embed-preview');
  await expect(card).toContainText('Kitchen tap repair');
  await expect.poll(async () => {
    const cardBox = await card.boundingBox();
    const shellBox = await message.getByTestId('embed-preview-large').boundingBox();
    return !!cardBox && !!shellBox && cardBox.y + cardBox.height <= shellBox.y + shellBox.height + 1;
  }).toBe(true);
});

// contract-test: supporting surface=gui.web assertions=chats.rendering.embed-prose-flow
test('code, diff, event and map previews stay between the paragraphs of their numbered steps', async ({ page }) => {
  await page.goto('/dev/preview/ReadOnlyMessage?theme=light&background=%23dbeafe&width=630&chrome=0&variant=otherEmbedsInsideList');
  await waitForComponentPreview(page);
  const list = page.getByTestId('message-content').locator('.ProseMirror > ol'); // playwright-determinism: allow (editor-generated list has no test id)
  await expect(list).toHaveAttribute('start', '3');
  const items = list.locator(':scope > li');
  await expect(items).toHaveCount(4);
  const examples = [
    { before: 'Read the code.', after: 'Then run the check.', preview: 'embed-full-width-wrapper' },
    { before: 'Read the diff.', after: 'Then review the change.', preview: 'embed-preview' },
    { before: 'Check the event.', after: 'Then make time for it.', preview: 'embed-preview' },
    { before: 'Open the map.', after: 'Then plan your route.', preview: 'embeds-map-view-renderer' },
  ];
  for (const [index, example] of examples.entries()) {
    await test.step(example.before, async () => {
      const item = items.nth(index);
      const before = item.getByText(example.before, { exact: true });
      const preview = item.getByTestId(example.preview).first();
      const after = item.getByText(example.after, { exact: true });
      await expect(before).toBeVisible();
      await expect(preview).toBeVisible();
      await expect(after).toBeVisible();
      await expect.poll(async () => {
        const [beforeBox, previewBox, afterBox] = await Promise.all([
          before.boundingBox(), preview.boundingBox(), after.boundingBox(),
        ]);
        return !!beforeBox && !!previewBox && !!afterBox && previewBox.height > 0
          && beforeBox.y + beforeBox.height <= previewBox.y + 1
          && previewBox.y + previewBox.height <= afterBox.y + 1;
      }).toBe(true);
    });
  }
});
