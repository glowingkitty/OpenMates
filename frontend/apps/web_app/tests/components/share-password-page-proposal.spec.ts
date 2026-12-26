import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/ui-proposals/share-password-page/After';
test.use({ trace: 'retain-on-failure' });

// contract-test: tooling
test('the password page is shown before and after its repair, at the width of a phone', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1200, height: 1100 });
	await page.goto(WARMUP_ROUTE.replace('/ui-proposals/share-password-page/After', '/compare/share-password-page'));
	for (const side of ['before', 'after']) {
		const frame = page.frameLocator(`[data-testid="ui-compare-${side}"] iframe`);
		await expect(frame.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', {
			timeout: 30_000
		});
		const button = frame.getByRole('button', { name: 'Access Chat' });
		await expect(button).toBeAttached();
		const hasColour = await button.evaluate((element) => getComputedStyle(element).backgroundImage !== 'none');
		expect(hasColour, `${side}: the button has its colour`).toBe(side === 'after');
		const phone = await frame.getByTestId('share-password-page-phone').boundingBox();
		const field = await frame.getByPlaceholder('Enter password').boundingBox();
		expect(phone && field, `${side}: phone and field are drawn`).toBeTruthy();
		const fits = field!.x + field!.width <= phone!.x + phone!.width;
		expect(fits, `${side}: the field ends inside the screen`).toBe(side === 'after');
	}
	await testInfo.attach('compare-before-after', {
		body: await page.getByTestId('ui-compare').screenshot(),
		contentType: 'image/png'
	});
});
