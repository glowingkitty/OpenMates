import { expect, test } from '../helpers/cookie-audit';
import { waitForComponentPreview } from '../helpers/component-preview';

// playwright-account: not_required reason=isolated_component_preview
// Real Privacy settings page (account-free preview), as approved by the owner on 16 Dec (TASK-3289).
const WARMUP_ROUTE = '/dev/preview/settings/privacy/SettingsHidePersonalDataPreview';
test.use({ trace: 'retain-on-failure' });

const url = (width = 480) => `${WARMUP_ROUTE}?theme=light&background=%23dbeafe&width=${width}&chrome=0`;

// contract-test: direct surface=gui.web assertions=pii.composer.category-choices,pii.composer.highlight-choices
test('privacy settings: one switch, what counts as personal, never-flagged words', async ({ page }, testInfo) => {
	await page.route('**/v1/auth/methods', (route) => route.fulfill({ json: { has_passkey: false, has_password: false, has_2fa: false } }));
	await page.setViewportSize({ width: 480, height: 1600 });
	await page.goto(url());
	await waitForComponentPreview(page);
	const canvas = page.getByTestId('component-preview-canvas');
	await expect(page.getByTestId('personal-data-master-protection')).toContainText('Privacy protection');
	await expect(canvas).not.toContainText('Enhanced');
	await expect(page.getByTestId('enhanced-personal-data-protection')).toHaveCount(0);
	for (const label of ['Names', 'Street addresses', 'Street with house number', 'City names', 'Companies and organisations', 'For developers', 'Never flagged', 'Add word']) {
		await expect(canvas).toContainText(label);
	}
	// Cities and companies are off by default; names are on.
	await expect(page.getByTestId('personal-data-category-cities').locator('input[type="checkbox"]')).not.toBeChecked();
	await expect(page.getByTestId('personal-data-category-organisations').locator('input[type="checkbox"]')).not.toBeChecked();
	await expect(page.getByTestId('personal-data-category-names').locator('input[type="checkbox"]')).toBeChecked();
	// The four icons that used to be blank show an image.
	for (const key of ['phone_numbers', 'addresses', 'iban_bank_account', 'passport_numbers']) {
		const image = await page.getByTestId(`personal-data-category-${key}`).locator('.icon').first()
			.evaluate((el) => getComputedStyle(el, '::before').backgroundImage);
		expect(image, `${key} icon has an image`).toMatch(/^url\(/);
	}
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	await testInfo.attach('privacy-settings-480', { body: await canvas.screenshot({ path: testInfo.outputPath('privacy-settings-480.png') }), contentType: 'image/png' });

	// A never-flagged word can be added and stays listed when switched off.
	await page.getByTestId('personal-data-add-never-flag-word').click();
	await page.getByTestId('personal-data-never-flag-field').fill('Brandenburger Tor');
	await page.getByTestId('personal-data-never-flag-field').press('Enter');
	const word = page.getByTestId('personal-data-never-flag-word').filter({ hasText: 'Brandenburger Tor' });
	await expect(word).toBeVisible();
	await expect(word.locator('input[type="checkbox"]')).toBeChecked();
	await word.getByTestId('personal-data-never-flag-word-toggle').click();
	await expect(word.locator('input[type="checkbox"]')).not.toBeChecked();
	await expect(word).toBeVisible();
	await testInfo.attach('privacy-settings-never-flagged', { body: await canvas.screenshot({ path: testInfo.outputPath('privacy-settings-never-flagged.png') }), contentType: 'image/png' });
});
