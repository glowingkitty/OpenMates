/* eslint-disable @typescript-eslint/no-require-imports */
// @privacy-promise: payment-data-minimization
export {};
// NOTE:
// This file is executed inside the official Playwright Docker image, which
// provides the @playwright/test module at runtime. To keep repo-wide TypeScript
// checks happy without requiring local Playwright installation, we use CommonJS
// require() and broad lint disables limited to this spec file.

/**
 * Settings → Buy Credits — Stripe (EU card) flow test.
 *
 * WHAT THIS TESTS:
 * - Logs in with a pre-existing test account.
 * - Opens Settings → Billing → Buy Credits.
 * - Selects a credit tier (first available).
 * - Waits for the Stripe Payment Element iframe to load directly.
 *   Non-EU paths route to Stripe Managed Payments instead.
 * - Fills in the Stripe EU test card (4000 0024 6000 0001 Finland — passes Radar EU rule).
 * - Submits the Stripe payment form.
 * - Verifies "purchase successful" message on the main page.
 *
 * ARCHITECTURE NOTES:
 * - The settings buy-credits flow uses SettingsBuyCreditsPayment.svelte.
 * - The default provider is Stripe (EU geo-detection or fallback).
 * - After consent, Payment.svelte renders a Stripe Payment Element iframe
 *   (title="Secure payment input frame").
 * - Clicking "Pay" triggers POST /create-order → Stripe charges the card.
 * - On success, ProcessingPayment polls /poll-order until SUCCEEDED, then
 *   dispatches purchaseCompleted → "purchase successful" is shown.
 *
 * STRIPE TEST CARD (used here):
 * - Card: 4000 0024 6000 0001 (Finland/EU card — required by Radar "block non-EU" rule) | Expiry: 12/34 | CVC: 123
 *
 * REQUIRED ENV VARS:
 * - OPENMATES_TEST_ACCOUNT_EMAIL (or slot-based variant)
 * - OPENMATES_TEST_ACCOUNT_PASSWORD
 * - OPENMATES_TEST_ACCOUNT_OTP_KEY
 *
 * SKIP CONDITIONS:
 * - Test account env vars are not set.
 */

const { test, expect } = require('./helpers/cookie-audit');
const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	assertNoMissingTranslations,
	fillStripeCardDetails,
	getTestAccount,
	setToggleChecked,
	configureCloudSignupUiForCi,
} = require('./signup-flow-helpers');

const { loginToTestAccount } = require('./helpers/chat-test-helpers');
const { expectSettingsPage, openBilling } = require('./helpers/timeline-settings');
const { skipWithoutCredentials } = require('./helpers/env-guard');

const consoleLogs: string[] = [];
const networkActivities: string[] = [];

test.beforeEach(async () => {
	consoleLogs.length = 0;
	networkActivities.length = 0;
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo: any) => {
	if (testInfo.status !== 'passed') {
		console.log('\n--- DEBUG INFO ON FAILURE ---');
		console.log('\n[RECENT CONSOLE LOGS]');
		consoleLogs.slice(-30).forEach((log: string) => console.log(log));
		console.log('\n[RECENT NETWORK ACTIVITIES]');
		networkActivities.slice(-20).forEach((activity: string) => console.log(activity));
		console.log('\n--- END DEBUG INFO ---\n');
	}
});

const { email: TEST_EMAIL, password: TEST_PASSWORD, otpKey: TEST_OTP_KEY } = getTestAccount();

// Stripe test card: Finland (FI) EU card — required because Radar blocks non-EU cards.
// See: https://docs.stripe.com/testing#international-cards
const STRIPE_TEST_CARD = '4000002460000001';

// ---------------------------------------------------------------------------
// Test: Settings → Buy Credits → Stripe (EU card) full checkout
// ---------------------------------------------------------------------------

/** Seeded for each isolated run; used here only to change the balance while the form is open. */
const SEEDED_GIFT_CARD_CODE = process.env.OPENMATES_E2E_GIFT_CARD_CODE;

/** What the card number field of the payment form holds right now. */
async function typedCardNumber(page: any): Promise<string> {
	return page
		.frameLocator('iframe[title="Secure payment input frame"]')
		.first()
		.locator('input[name="number"], input[name="cardNumber"], input[autocomplete="cc-number"]')
		.first()
		.inputValue({ timeout: 10000 });
}

// contract-test: direct surface=gui.web assertions=billing.purchase.provider-routing,billing.documents.visible-downloadable,billing.access.authenticated-first-party
test('settings buy credits: completes full Stripe (EU card) purchase flow', async ({
	page
}: {
	page: any;
}) => {
	test.slow();
	// Allow extra time for Stripe payment processing + polling loop.
	test.setTimeout(420000);

	page.on('console', (msg: any) =>
		consoleLogs.push(`[${new Date().toISOString()}] [${msg.type()}] ${msg.text()}`)
	);
	let apiOrigin = '';
	page.on('request', (req: any) => {
		if (!apiOrigin && new URL(req.url()).pathname.startsWith('/v1/auth/')) apiOrigin = new URL(req.url()).origin;
	});
	page.on('request', (req: any) =>
		networkActivities.push(`[${new Date().toISOString()}] >> ${req.method()} ${req.url()}`)
	);
	page.on('response', (res: any) =>
		networkActivities.push(`[${new Date().toISOString()}] << ${res.status()} ${res.url()}`)
	);

	// ─── Skip guards ─────────────────────────────────────────────────────────────

	skipWithoutCredentials(test, TEST_EMAIL, TEST_PASSWORD, TEST_OTP_KEY);

	const log = createSignupLogger('SETTINGS_BUY_CREDITS_STRIPE');
	const screenshot = createStepScreenshotter(log, { filenamePrefix: 'settings-stripe' });
	await archiveExistingScreenshots(log);

	await page.route('**/v1/payments/config**', async (route: any) => {
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				provider: 'stripe',
				public_key: 'pk_test_51RG0OnRxFvyhqY5pj03qMj6CnWrmI2Thcm8RkEBo7zHIJ7bobKs9jCwcbF0tcNUcP9fcswKSYs01kTqyIJsFMkMr00k9PWB2ZP',
				environment: 'sandbox',
				bank_transfer_available: false,
				is_eu: true,
				use_managed_payments: false,
			}),
		});
	});

	// ─── Login ────────────────────────────────────────────────────────────────────

	await configureCloudSignupUiForCi(page);
	// The Stripe script must not load on the visitor's first page or while signing in; only when paying.
	const stripeScriptRequests: string[] = [];
	page.on('request', (request: any) => {
		if (/^https:\/\/js\.stripe\.com\//.test(request.url())) stripeScriptRequests.push(request.url());
	});
	await loginToTestAccount(page, log, screenshot);
	expect(stripeScriptRequests, 'no Stripe script request before the payment form opens').toEqual([]);
	// Allow auth state + decryption to fully propagate before navigating to settings.
	await page.waitForTimeout(4000);

	// ─── Open Settings ───────────────────────────────────────────────────────────

	await openBilling(page);
	log('Navigated to Billing.');
	await screenshot(page, 'billing-page');

	const buyCreditsItem = page
		.locator('[data-testid="tl-settings-page"] [data-testid="menu-item"][role="menuitem"]')
		.filter({ hasText: /buy credits/i });
	await expect(buyCreditsItem).toBeVisible({ timeout: 10000 });
	await buyCreditsItem.click();
	await expectSettingsPage(page, 'billing/buy-credits');
	log('Navigated to Buy Credits.');
	await screenshot(page, 'buy-credits-page');

	// Verify pricing tiers are rendered
	await expect(async () => {
		const tierItems = page.locator(
			'[data-testid="tl-settings-page"] [data-testid="menu-item"][role="menuitem"]'
		);
		const count = await tierItems.count();
		expect(count).toBeGreaterThanOrEqual(3);
	}).toPass({ timeout: 15000 });
	log('Pricing tiers visible.');
	await screenshot(page, 'pricing-tiers');

	// ─── Select first pricing tier ────────────────────────────────────────────────

	const firstTier = page
		.locator('[data-testid="tl-settings-page"] [data-testid="menu-item"][role="menuitem"]')
		.first();
	await expect(firstTier).toBeVisible({ timeout: 5000 });
	await firstTier.click();
	log('Selected first pricing tier.');
	await screenshot(page, 'tier-selected');

	// ─── Payment form ───────────────────────────────────────────────────────────
	// If there are saved payment methods, the component shows the saved methods list
	// with an "Add Payment Method" button. If there are none, the payment form shows
	// directly. Either path is valid — click the button when present, otherwise skip.
	const addPaymentMethodBtn = page.getByTestId('add-payment-method');
	const hasAddBtn = await addPaymentMethodBtn
		.waitFor({ state: 'attached', timeout: 15000 })
		.then(() => true)
		.catch(() => false);
	if (hasAddBtn) {
		await addPaymentMethodBtn.scrollIntoViewIfNeeded();
		await addPaymentMethodBtn.click();
		log('Clicked Add Payment Method button.');
	} else {
		log('No saved cards — payment form shown directly.');
	}
	const consentToggle = page.locator('#limited-refund-consent-toggle');
	if (await consentToggle.waitFor({ state: 'attached', timeout: 5000 }).then(() => true).catch(() => false)) {
		await setToggleChecked(consentToggle, true);
		log('Accepted limited refund consent.');
	}
	await screenshot(page, 'payment-screen');

	// Wait for the Stripe Payment Element iframe to load directly.
	// Non-EU geo now routes to Stripe Managed Payments.
	// For the EU card test, click "Pay with an EU card instead" (switch-to-stripe)
	// if the Managed Payments checkout loaded instead.
	await page.waitForSelector('iframe', { state: 'attached', timeout: 20000 });

	const switchToStripeBtn = page.getByTestId('switch-to-stripe');
	const isManagedFlow = await switchToStripeBtn.isVisible({ timeout: 5000 }).catch(() => false);
	if (isManagedFlow) {
		await switchToStripeBtn.click();
		log('Managed Payments detected. Clicked "Pay with an EU card instead".');
		await page.waitForTimeout(3000);
		await screenshot(page, 'after-eu-switch');
	}

	// Now the Stripe Payment Element iframe should be present in the DOM.
	await page.waitForSelector('iframe[title="Secure payment input frame"]', {
		state: 'attached',
		timeout: 30000
	});
	log('Stripe Payment Element iframe loaded.');
	expect(stripeScriptRequests.length, 'the Stripe script loads when the payment form opens').toBeGreaterThan(0);

	// Wait for the card input fields to become interactive.
	await page.waitForTimeout(2000);
	await screenshot(page, 'stripe-payment-form');

	await fillStripeCardDetails(page, STRIPE_TEST_CARD);
	await screenshot(page, 'stripe-card-filled');
	log('Stripe test card details filled.');

	// New credits can arrive while someone is typing (a gift card on another device, a refund). The
	// form must stay as it is. A page built anew would get a fresh, empty card form.
	if (SEEDED_GIFT_CARD_CODE) {
		const cardFrame = await page.locator('iframe[title="Secure payment input frame"]').first().elementHandle();
		const typedBefore = await typedCardNumber(page);
		expect(typedBefore.replace(/\s/g, ''), 'the card number is in the form').toBe(STRIPE_TEST_CARD);
		const redeemed = await page.evaluate(
			async ({ url, code }: { url: string; code: string }) => {
				const response = await fetch(url, {
					method: 'POST',
					credentials: 'include',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ code })
				});
				return { status: response.status, success: (await response.json()).success === true };
			},
			{ url: new URL('/v1/payments/redeem-gift-card', apiOrigin).href, code: SEEDED_GIFT_CARD_CODE }
		);
		expect(redeemed, 'the credits of the account really change').toEqual({ status: 200, success: true });
		// playwright-determinism: allow -- nothing may happen to the form here; the new balance needs a few seconds to reach the open page
		await page.waitForTimeout(8000);
		expect(await cardFrame.evaluate((frame: Element) => frame.isConnected), 'the payment form was not built anew').toBe(true);
		expect(await typedCardNumber(page), 'the typed card number is still there').toBe(typedBefore);
		await screenshot(page, 'stripe-card-kept-after-new-credits');
		log('New credits arrived; the payment form kept what was typed.');
	}

	const paymentSubmittedAt = new Date().toISOString();
	// The submit button is "Buy for X EUR" (exact text varies by tier).
	// Use type="submit" to avoid matching "Pay with a non-EU card" or "Payment" header.
	const stripePayButton = page
		.locator(
			'button[type="submit"].buy-button, button[type="submit"]:has-text("Buy for"), button[type="submit"]:has-text("Pay")'
		)
		.first();
	await expect(stripePayButton).toBeVisible({ timeout: 15000 });
	await expect(stripePayButton).toBeEnabled({ timeout: 10000 });
	await stripePayButton.click();
	log('Clicked Stripe Pay button — waiting for success confirmation.', {
		paymentSubmittedAt
	});

	// ─── Verify purchase success ──────────────────────────────────────────────────

	await expect(page.getByText(/purchase successful/i).first()).toBeVisible({ timeout: 120000 });
	await screenshot(page, 'purchase-success');
	log('Purchase confirmed successful.');

	await assertNoMissingTranslations(page);
	log('Test complete.');
});
