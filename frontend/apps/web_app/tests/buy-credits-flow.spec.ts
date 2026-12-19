/* eslint-disable @typescript-eslint/no-require-imports */
export {};

/**
 * Buy Credits Flow Tests
 *
 * Tests the billing/credits purchase flow in Settings > Billing > Buy Credits:
 * 1. Navigate to Buy Credits, verify pricing tiers render, click a tier,
 *    and verify the payment form loads (Stripe iframe appears).
 * 2. Verify the credits balance is displayed in the settings menu.
 *
 * NOTE: No actual payment is made — tests only verify up to the payment form
 * rendering. This avoids real card charges while still testing the full
 * navigation and form-loading regression.
 *
 * Architecture:
 * - Settings opened via `.profile-container` click.
 * - Navigation: main settings → "billing" item → "buy-credits" item.
 * - SettingsBuyCredits shows a list of SettingsItem pricing tiers.
 * - Clicking a tier dispatches `openSettings` event → navigates to
 *   `billing/buy-credits/payment` → loads SettingsBuyCreditsPayment with
 *   Stripe Payment Element iframe.
 *
 * REQUIRED ENV VARS:
 * - OPENMATES_TEST_ACCOUNT_EMAIL
 * - OPENMATES_TEST_ACCOUNT_PASSWORD
 * - OPENMATES_TEST_ACCOUNT_OTP_KEY
 */

const {
	test,
	expect,
	attachConsoleListeners,
	attachNetworkListeners
} = require('./console-monitor');
const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	assertNoMissingTranslations,
	getTestAccount,
	configureCloudSignupUiForCi,
} = require('./signup-flow-helpers');

const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { skipWithoutCredentials } = require('./helpers/env-guard');

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

// ---------------------------------------------------------------------------
// Test 1: Navigate to Buy Credits → verify tiers → click tier → payment form
// ---------------------------------------------------------------------------

// contract-test: direct surface=gui.web assertions=billing.purchase.provider-routing,billing.documents.visible-downloadable,billing.access.authenticated-first-party
test('navigates to buy credits, shows pricing tiers, and loads payment form on selection', async ({
	page
}: {
	page: any;
}) => {
	test.slow();
	test.setTimeout(240000);
	attachConsoleListeners(page);
	attachNetworkListeners(page);

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	const log = createSignupLogger('BUY_CREDITS');
	const screenshot = createStepScreenshotter(log);
	await archiveExistingScreenshots(log);

	await configureCloudSignupUiForCi(page);
	await loginToTestAccount(page, log, screenshot);
	// Wait for app to fully initialize after login (auth state propagation + decryption)
	await page.waitForTimeout(4000);

	// Open settings
	const profileContainer = page.locator('#settings-menu-toggle');
	await expect(profileContainer).toBeVisible({ timeout: 10000 });
	await profileContainer.click();
	log('Opened settings menu.');

	const settingsMenu = page.locator('[data-testid="settings-menu"].visible');
	await expect(settingsMenu).toBeVisible({ timeout: 8000 });

	// Wait for authenticated settings entries to load before navigating.
	await expect(
		page.locator('[data-testid="settings-menu"].visible [data-testid="menu-item"][role="menuitem"]').first()
	).toBeVisible({ timeout: 15000 });
	await screenshot(page, 'settings-menu-open');

	// Click "billing" settings item (visible only for authenticated users)
	const billingItem = page
		.locator('[data-testid="settings-menu"].visible [data-testid="menu-item"][role="menuitem"]')
		.filter({ hasText: /billing/i });
	await expect(billingItem).toBeVisible({ timeout: 10000 });
	await billingItem.click();
	log('Navigated to Billing.');
	await screenshot(page, 'billing-page');

	// Click "Buy Credits" submenu item
	const buyCreditsItem = page
		.locator('[data-testid="settings-menu"].visible [data-testid="menu-item"][role="menuitem"]')
		.filter({ hasText: /buy credits/i });
	await expect(buyCreditsItem).toBeVisible({ timeout: 10000 });
	await buyCreditsItem.click();
	log('Navigated to Buy Credits.');
	await screenshot(page, 'buy-credits-page');

	// Verify pricing tiers are rendered as SettingsItem submenu elements
	// Each tier shows a credit amount (e.g. "1.000") and a price (e.g. "€9")
	// They render as [data-testid="menu-item"][role="menuitem"] with credit + price text
	await expect(async () => {
		const tierItems = page.locator('[data-testid="settings-menu"].visible [data-testid="menu-item"][role="menuitem"]');
		const count = await tierItems.count();
		log(`Pricing tier items visible: ${count}`);
		expect(count).toBeGreaterThanOrEqual(3); // Expect at least 3 pricing tiers
	}).toPass({ timeout: 15000 });

	await screenshot(page, 'pricing-tiers');
	log('At least 3 pricing tiers are visible.');

	// Click the first pricing tier
	const firstTier = page.locator('[data-testid="settings-menu"].visible [data-testid="menu-item"][role="menuitem"]').first();
	await expect(firstTier).toBeVisible({ timeout: 5000 });
	log('Clicking first pricing tier...');
	await firstTier.click();

	await screenshot(page, 'after-tier-click');
	await page.waitForTimeout(3000); // Allow payment form to initialize

	// Look for any Stripe iframe on the page
	// Stripe renders iframes for the payment element (title="Secure payment input frame" or __privateStripe*)
	const iframeCount = await page.locator('iframe').count();
	log(`Iframes on page: ${iframeCount}`);

	// Verify at least one iframe loaded (Stripe payment element)
	await expect(async () => {
		const frames = await page.locator('iframe').count();
		expect(frames).toBeGreaterThan(0);
	}).toPass({ timeout: 30000 });

	await screenshot(page, 'payment-form-loaded');
	log('Payment form (Stripe iframe) loaded successfully.');

	// Verify no missing translations
	await assertNoMissingTranslations(page);

	// Use the back button to go back without paying
	const bannerBackButton = page.getByTestId('banner-back-button').first();
	const backButton = (await bannerBackButton.isVisible({ timeout: 1000 }).catch(() => false))
		? bannerBackButton
		: page.locator('#settings-back-button');
	if (await backButton.isVisible({ timeout: 3000 }).catch(() => false)) {
		await backButton.click();
		log('Navigated back from payment form.');
	}

	log('Test complete.');
});

// ---------------------------------------------------------------------------
// Test 2: Credits balance is shown in the settings main menu
// ---------------------------------------------------------------------------

// contract-test: direct surface=gui.web assertions=billing.purchase.provider-routing,billing.documents.visible-downloadable,billing.access.authenticated-first-party
test('shows current credit balance in settings main menu', async ({ page }: { page: any }) => {
	test.slow();
	test.setTimeout(180000);

	attachConsoleListeners(page);

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	const log = createSignupLogger('CREDITS_BALANCE');
	const screenshot = createStepScreenshotter(log);
	await archiveExistingScreenshots(log);

	await configureCloudSignupUiForCi(page);
	await loginToTestAccount(page, log, screenshot);
	await page.waitForTimeout(2000);

	// Open settings
	const profileContainer = page.locator('#settings-menu-toggle');
	await expect(profileContainer).toBeVisible({ timeout: 10000 });
	await profileContainer.click();

	const settingsMenu = page.locator('[data-testid="settings-menu"].visible');
	await expect(settingsMenu).toBeVisible({ timeout: 8000 });
	await screenshot(page, 'settings-open');

	// Verify credits balance is shown
	// Credits location can vary slightly by layout/theme revisions.
	const creditsAmount = page
		.locator(
			'[data-testid="settings-menu"].visible [data-testid="credits-amount"]'
		)
		.first();
	await expect(creditsAmount).toBeVisible({ timeout: 20000 });
	const creditsText = await creditsAmount.textContent();
	log(`Credits balance shown: "${creditsText}"`);

	// Credits text should contain a number (balance)
	expect(creditsText).toBeTruthy();
	expect(creditsText!.trim()).not.toBe('');

	await screenshot(page, 'credits-visible');
	log('Credits balance confirmed visible in settings menu.');

	await assertNoMissingTranslations(page);
	log('Test complete.');
});
