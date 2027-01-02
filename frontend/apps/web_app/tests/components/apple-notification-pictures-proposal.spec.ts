import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/ui-proposals/apple-notification-pictures/After';
// UI proposal (TASK-9918): reviewed by Marco on
// /dev/preview/compare/apple-notification-pictures before it is built.
test.use({ trace: 'retain-on-failure' });

// contract-test: tooling
// Tall enough for the whole page: the preview scrolls inside, and a screenshot stops at the window.
for (const [width, height] of [[1000, 2000], [390, 5200]]) {
	test(`notification pictures: every state is shown at ${width}px`, async ({ page }, testInfo) => {
		await page.setViewportSize({ width, height });
		await page.goto(`${WARMUP_ROUTE}?theme=light&width=${width}&chrome=0`);
		await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
		const proposal = page.getByTestId('apple-notification-pictures-proposal');
		await expect(proposal.locator('article img')).toHaveCount(3);
		await expect(proposal.locator('figure img')).toHaveCount(6);
		await expect.poll(() => proposal.locator('img').evaluateAll((images) =>
			images.every((image) => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
		expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
		const name = `notification-pictures-${width}`;
		await testInfo.attach(name, { body: await proposal.screenshot({ path: testInfo.outputPath(`${name}.png`) }), contentType: 'image/png' });
	});
}
