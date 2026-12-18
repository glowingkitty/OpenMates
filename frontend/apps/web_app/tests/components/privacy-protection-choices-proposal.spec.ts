import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/ui-proposals/privacy-protection-choices/After';
// UI proposal for TASK-3289 (owner design 16 Dec): reviewed by Marco on
// /dev/preview/compare/privacy-protection-choices before it is built.
test.use({ trace: 'retain-on-failure' });

const url = (variant: string, width = 480) =>
	`${WARMUP_ROUTE}?variant=${variant}&theme=light&background=%23dbeafe&width=${width}&chrome=0`;

async function ready(page: import('@playwright/test').Page) {
	await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
}

async function noHorizontalOverflow(page: import('@playwright/test').Page) {
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

// contract-test: tooling
test('settings: one switch, what counts as personal, never-flagged words', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 480, height: 1400 });
	await page.goto(url('settings'));
	await ready(page);
	const settings = page.getByTestId('proposal-privacy-settings');
	await expect(settings).toContainText('Privacy protection');
	await expect(settings).not.toContainText('Enhanced');
	for (const label of ['Names', 'Street addresses', 'City names', 'Companies and organisations', 'Never flagged', 'Brandenburger Tor', 'Add word']) {
		await expect(settings).toContainText(label);
	}
	for (const icon of ['phone', 'maps', 'money', 'lock']) {
		const image = await page.getByTestId(`proposal-category-${icon}-icon`).evaluate((el) => getComputedStyle(el, '::before').backgroundImage);
		expect(image, `${icon} icon has an image`).toMatch(/^url\(/);
	}
	await noHorizontalOverflow(page);
	await testInfo.attach('settings-480', { body: await settings.screenshot({ path: testInfo.outputPath('settings-480.png') }), contentType: 'image/png' });

	await page.goto(url('settingsSlowDevice'));
	await ready(page);
	await expect(page.getByTestId('proposal-privacy-settings')).toContainText('only the quick check runs');
	await testInfo.attach('settings-slow-device-480', {
		body: await page.getByTestId('proposal-privacy-settings').screenshot({ path: testInfo.outputPath('settings-slow-device-480.png') }),
		contentType: 'image/png'
	});
});

// contract-test: tooling
test('message input: highlight choices and found-at-send state', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 600, height: 700 });
	await page.goto(url('highlightMenu', 600));
	await ready(page);
	const menu = page.getByTestId('proposal-highlight-menu');
	await expect(menu.getByRole('button', { name: 'Keep this' })).toBeVisible();
	await expect(menu.getByRole('button', { name: 'Never flag this word' })).toBeVisible();
	const menuBox = await menu.boundingBox();
	expect(menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= 600).toBe(true);
	// The menu sits between the banner and the input and points at the tapped name.
	const bannerBox = await page.getByTestId('proposal-banner').boundingBox();
	const nameBox = await page.getByTestId('proposal-tapped-highlight').boundingBox();
	expect(bannerBox && menuBox && menuBox.y >= bannerBox.y + bannerBox.height).toBe(true);
	expect(nameBox && menuBox && nameBox.x + nameBox.width > menuBox.x && nameBox.x < menuBox.x + menuBox.width).toBe(true);
	await noHorizontalOverflow(page);
	await testInfo.attach('highlight-menu-600', { body: await page.getByTestId('proposal-composer').screenshot({ path: testInfo.outputPath('highlight-menu-600.png') }), contentType: 'image/png' });

	await page.goto(url('foundAtSend', 600));
	await ready(page);
	await expect(page.getByTestId('proposal-banner')).toContainText('Not sent yet');
	await expect(page.getByTestId('proposal-highlight-menu')).toHaveCount(0);
	await testInfo.attach('found-at-send-600', { body: await page.getByTestId('proposal-composer').screenshot({ path: testInfo.outputPath('found-at-send-600.png') }), contentType: 'image/png' });
});
