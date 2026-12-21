// playwright-account: not_required reason=public_example_uploaded_image
import { expect, test } from './helpers/cookie-audit';

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

// contract-test: direct surface=gui.web assertions=shared-embed-fullscreen.pinch-open
test('pinching an attached image opens the same fullscreen as tapping it', async ({ page, context, browserName }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Uses Chromium mobile touch input through CDP');
  test.setTimeout(120_000);
  // The published chat includes a completed upload and its real checked-in image.
  // Using it keeps the gesture test independent of the upload service.
  await page.goto('/#chat-id=example-screenshot-to-html-pricing');
  await expect(page.getByTestId('example-chat-badge')).toBeVisible();
  const uploadedImage = page.getByRole('img', { name: 'simple-card-input.png', exact: true });
  const card = page.getByTestId('embed-preview').filter({ has: uploadedImage });
  const image = card.getByRole('img', { name: 'simple-card-input.png', exact: true });
  await expect(image).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
  await image.scrollIntoViewIfNeeded();
  const fullscreen = page.getByTestId('embed-fullscreen-overlay');
  await card.getByTestId('result-preview-expand').tap();
  await expect(fullscreen).toBeVisible();
  await expect(fullscreen).toContainText('simple-card-input.png');
  await fullscreen.getByTestId('embed-minimize').click();
  await expect(fullscreen).toBeHidden();
  await image.scrollIntoViewIfNeeded();
  const { x, y } = await image.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return {
      x: bounds.left + bounds.width / 2,
      y: (Math.max(0, bounds.top) + Math.min(innerHeight, bounds.bottom)) / 2,
    };
  });
  const pageState = () => page.evaluate(() => [performance.timeOrigin, visualViewport?.scale, scrollX, scrollY]);
  const before = await pageState();
  const input = await context.newCDPSession(page);
  await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x - 18, y, id: 1 }, { x: x + 18, y, id: 2 }] });
  await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - 38, y, id: 1 }, { x: x + 38, y, id: 2 }] });
  await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(fullscreen).toBeVisible();
  await expect(fullscreen).toContainText('simple-card-input.png');
  expect(await pageState()).toEqual(before);
  await testInfo.attach('uploaded-image-pinched-fullscreen', { body: await page.screenshot(), contentType: 'image/png' });
  await fullscreen.getByTestId('embed-minimize').click();
  await expect(fullscreen).toBeHidden();
  await expect(image).toBeVisible();
  await expect(image).not.toHaveAttribute('data-content-zoomed', '');
});
