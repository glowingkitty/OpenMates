import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/ui-proposals/share-sheet-composer/After';
// UI proposal (owner request 19 Dec): reviewed by Marco on
// /dev/preview/compare/share-sheet-composer before it is built.
test.use({ trace: 'retain-on-failure' });

// contract-test: tooling
test('share sheet: destination picker, attached shared items and send button', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 390, height: 640 });
	await page.goto(`${WARMUP_ROUTE}?theme=light&width=390&chrome=0`);
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
	const sheet = page.getByTestId('share-sheet-proposal');
	await expect(page.getByTestId('share-destination-picker')).toBeVisible();
	await expect(page.getByTestId('share-destination')).toHaveCount(6);
	await expect(page.getByTestId('share-destination').first()).toHaveAttribute('aria-checked', 'true');
	await expect(sheet).toContainText('Kitchen renovation budget');
	const attachments = page.getByTestId('share-attachments');
	await expect(attachments).toBeVisible();
	await expect(attachments).toContainText('food markets in Lisbon');
	await expect(attachments.locator('img[src*="group1.jpg"]').first()).toBeVisible();
	await expect(page.getByTestId('composer-send-button')).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	await testInfo.attach('share-sheet-proposal', { body: await sheet.screenshot({ path: testInfo.outputPath('share-sheet-proposal.png') }), contentType: 'image/png' });
});
