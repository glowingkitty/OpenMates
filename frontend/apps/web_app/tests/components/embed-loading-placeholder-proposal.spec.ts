import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/ui-proposals/embed-loading-placeholder/After';
// UI proposal for TASK-3650 (owner requirement 19 Dec): reviewed by Marco on
// /dev/preview/compare/embed-loading-placeholder before it is built.
test.use({ trace: 'retain-on-failure' });

const url = (variant: string, width = 520) =>
	`${WARMUP_ROUTE}?variant=${variant}&theme=light&width=${width}&chrome=0`;

type Page = import('@playwright/test').Page;

async function ready(page: Page) {
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
}

const textBelowTop = (page: Page) => page.getByTestId('proposal-text-below').evaluate((el) => Math.round(el.getBoundingClientRect().top));

// contract-test: tooling
test('proposed: final-size placeholder, then the card fades in and no text moves', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 560, height: 700 });
	await page.goto(url('proposed'));
	await ready(page);
	const demo = page.getByTestId('proposal-embed-loading');
	await expect(demo).toHaveAttribute('data-loaded', 'false');
	const slot = page.getByTestId('proposal-embed-slot').first();
	expect(await slot.boundingBox()).toMatchObject({ width: 300, height: 200 });
	const before = await textBelowTop(page);
	await testInfo.attach('proposed-placeholder', { body: await demo.screenshot({ path: testInfo.outputPath('proposed-placeholder.png') }), contentType: 'image/png' });
	await expect(demo).toHaveAttribute('data-loaded', 'true', { timeout: 5_000 });
	await expect(page.getByTestId('proposal-embed-placeholder').first()).toHaveCSS('opacity', '0', { timeout: 2_000 });
	expect(await textBelowTop(page), 'text below the card stays where it was').toBe(before);
	expect(await slot.boundingBox()).toMatchObject({ width: 300, height: 200 });
	await testInfo.attach('proposed-loaded', { body: await demo.screenshot({ path: testInfo.outputPath('proposed-loaded.png') }), contentType: 'image/png' });
});

// contract-test: tooling
test('current: the empty slot fills later and pushes the text down (the defect)', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 560, height: 700 });
	await page.goto(url('currentEmpty'));
	await ready(page);
	const empty = await textBelowTop(page);
	await testInfo.attach('current-empty', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('current-empty.png') }), contentType: 'image/png' });
	await page.goto(url('currentLoaded'));
	await ready(page);
	expect(await textBelowTop(page) - empty, 'today the card pushes the text down').toBeGreaterThan(50);
	await testInfo.attach('current-loaded', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('current-loaded.png') }), contentType: 'image/png' });
});

// contract-test: tooling
test('group and mobile placeholders keep the final card sizes', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1100, height: 700 });
	await page.goto(url('placeholderGroup', 1040));
	await ready(page);
	await expect(page.getByTestId('proposal-embed-slot')).toHaveCount(3);
	for (const box of await page.getByTestId('proposal-embed-slot').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON())))
		expect(box).toMatchObject({ width: 300, height: 200 });
	await testInfo.attach('group-placeholder', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('group-placeholder.png') }), contentType: 'image/png' });

	await page.setViewportSize({ width: 400, height: 800 });
	await page.goto(url('placeholderMobile', 380));
	await ready(page);
	expect(await page.getByTestId('proposal-embed-slot').first().boundingBox()).toMatchObject({ width: 150, height: 290 });
	await testInfo.attach('mobile-placeholder', { body: await page.getByTestId('proposal-embed-loading').screenshot({ path: testInfo.outputPath('mobile-placeholder.png') }), contentType: 'image/png' });
});
