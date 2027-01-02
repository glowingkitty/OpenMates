/* eslint-disable @typescript-eslint/no-require-imports */
export {};
// NOTE:
// This file is executed inside the official Playwright Docker image, which
// provides the @playwright/test module at runtime. To keep repo-wide TypeScript
// checks happy without requiring local Playwright installation, we use CommonJS
// require() and broad lint disables limited to this spec file.
const { test, expect } = require('./helpers/cookie-audit');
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
		consoleLogs.slice(-30).forEach((log) => console.log(log));

		console.log('\n[RECENT NETWORK ACTIVITIES]');
		networkActivities.slice(-30).forEach((activity) => console.log(activity));
		console.log('\n--- END DEBUG INFO ---\n');
	}
});

const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	setToggleChecked,
	generateTotp,
	assertNoMissingTranslations,
	getIsolatedTestAccount
} = require('./signup-flow-helpers');

const { loginToTestAccount, openSignupInterface } = require('./helpers/chat-test-helpers');
const { expectSignedInTimeline, expectSignedOutTimeline } = require('./helpers/timeline-signup');
const { openTimelineSettings, openSettingsBySearch, closeTimelineSettings } = require('./helpers/timeline-settings');

/**
 * Backup codes SETTINGS test — validates the standalone "Reset Backup Codes"
 * feature in Settings > Account > Security > Two-Factor Authentication.
 *
 * ARCHITECTURE NOTES:
 * - Uses isolated account slot 16 because this flow resets backup codes.
 * - Phase 1: Logs in with password + OTP.
 * - Phase 2: Navigates to Settings > Security > 2FA, clicks "Reset Backup Codes".
 * - Phase 3: Authenticates via SecurityAuth (password + OTP).
 * - Phase 4: Verifies new backup codes are displayed (count, format XXXX-XXXX-XXXX).
 * - Phase 5: Confirms codes stored, verifies success message on overview.
 *
 * This does NOT test login with backup codes (see backup-code-login-flow.spec.ts).
 *
 * REQUIRED ENV VARS:
 * - Isolated slot 16 credentials, routed by scripts/run_tests.py.
 */

const {
	email: OPENMATES_TEST_ACCOUNT_EMAIL,
	password: OPENMATES_TEST_ACCOUNT_PASSWORD,
	otpKey: OPENMATES_TEST_ACCOUNT_OTP_KEY
} = getIsolatedTestAccount('backup-codes-settings.spec.ts');

test.describe.configure({ mode: 'serial' });

// contract-test: direct surface=gui.web assertions=auth.sensitive-actions.recent-verification,auth.login.method-convergence
test('resets backup codes via Settings > Security > 2FA', async ({
	page,
	context
}: {
	page: any;
	context: any;
}) => {
	// Listen for console logs
	page.on('console', (msg: any) => {
		const timestamp = new Date().toISOString();
		consoleLogs.push(`[${timestamp}] [${msg.type()}] ${msg.text()}`);
	});

	// Listen for network requests
	page.on('request', (request: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] >> ${request.method()} ${request.url()}`);
	});

	// Listen for network responses
	page.on('response', (response: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] << ${response.status()} ${response.url()}`);
	});

	test.slow();
	test.setTimeout(240000);

	const logCheckpoint = createSignupLogger('BACKUP_CODES_SETTINGS');
	const takeStepScreenshot = createStepScreenshotter(logCheckpoint, {
		filenamePrefix: 'backup-codes-settings'
	});

	await archiveExistingScreenshots(logCheckpoint);

	// Validate required environment variables
	skipWithoutCredentials(test, OPENMATES_TEST_ACCOUNT_EMAIL, OPENMATES_TEST_ACCOUNT_PASSWORD, OPENMATES_TEST_ACCOUNT_OTP_KEY);

	// Grant clipboard permissions for "Copy" actions
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);

	logCheckpoint('Starting backup codes settings test.', {
		email: OPENMATES_TEST_ACCOUNT_EMAIL
	});

	// ========================================================================
	// PHASE 1: Login with password + OTP (via shared helper with clock-drift compensation)
	// ========================================================================

	await loginToTestAccount(page, logCheckpoint, takeStepScreenshot, { waitForEditor: false });
	logCheckpoint('Login successful.');
	await takeStepScreenshot(page, 'logged-in');

	// ========================================================================
	// PHASE 2: Navigate to Settings > Security > 2FA
	// ========================================================================

	await openSettingsBySearch(page, 'two-factor', /two-factor/i, 'account/security/2fa');
	await takeStepScreenshot(page, 'tfa-overview');
	logCheckpoint('Navigated to 2FA settings.');

	// ========================================================================
	// PHASE 3: Click "Reset Backup Codes" and authenticate
	// ========================================================================

	// Click "Reset Backup Codes" button (secondary button in action-buttons)
	const resetCodesButton = page
		.getByRole('button')
		.filter({ hasText: /reset.*backup.*codes/i });
	await expect(resetCodesButton).toBeVisible({ timeout: 10000 });
	await resetCodesButton.click();
	await takeStepScreenshot(page, 'reset-codes-clicked');
	logCheckpoint('Clicked Reset Backup Codes button.');

	// With two-factor switched on, a current code proves this action by itself.
	const authModal = page.locator('[role="dialog"]');
	await expect(authModal).toBeVisible({ timeout: 10000 });
	const authTfaInput = authModal.getByTestId('tfa-input');
	await expect(authTfaInput).toBeVisible({ timeout: 15000 });
	// The login used up the code of its time step; a code counts only once.
	const secondsIntoStep = Math.floor(Date.now() / 1000) % 30;
	// playwright-determinism: allow (the next code begins with the clock; nothing on the page announces that)
	await page.waitForTimeout((30 - secondsIntoStep) * 1000 + 1000);
	const proofRequest = page.waitForRequest(
		(request: any) =>
			request.method() === 'POST' && request.url().includes('/v1/auth/sensitive/totp/verify')
	);
	await authTfaInput.fill(generateTotp(OPENMATES_TEST_ACCOUNT_OTP_KEY));
	expect((await proofRequest).postDataJSON().purpose).toBe('backup_codes');
	await expect(authModal).toBeHidden({ timeout: 15000 });
	logCheckpoint('Proved the action with a fresh code.');

	// ========================================================================
	// PHASE 4: Verify backup codes are displayed
	// ========================================================================

	// Wait for backup codes container to appear
	const backupCodesContainer = page.getByTestId('tfa-backup-codes');
	await expect(backupCodesContainer).toBeVisible({ timeout: 20000 });
	await takeStepScreenshot(page, 'backup-codes-displayed');
	logCheckpoint('Backup codes displayed after reset.');

	// Read all backup codes from the UI
	const codeElements = page.getByTestId('code-item').locator('code');
	const codeCount = await codeElements.count();
	expect(codeCount, 'Expected 5 backup codes to be displayed.').toBe(5);
	logCheckpoint('Verified 5 backup codes displayed.', { count: codeCount });

	// Verify code format: XXXX-XXXX-XXXX
	const backupCodes: string[] = [];
	for (let i = 0; i < codeCount; i++) {
		const code = await codeElements.nth(i).textContent();
		if (code) {
			const trimmed = code.trim();
			backupCodes.push(trimmed);
			expect(trimmed, `Backup code ${i + 1} should match XXXX-XXXX-XXXX format.`).toMatch(
				/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/
			);
		}
	}
	logCheckpoint('Verified all backup code formats.', { codes: backupCodes.length });

	// ========================================================================
	// PHASE 5: Confirm codes stored and verify success
	// ========================================================================

	// Check the confirmation checkbox
	const confirmCheckbox = page.getByTestId('confirm-checkbox').locator('input[type="checkbox"]');
	await setToggleChecked(confirmCheckbox, true);
	await expect(confirmCheckbox).toBeChecked();
	logCheckpoint('Checked confirmation checkbox.');

	// Click "Done" button (reset flow uses "Done" instead of "Complete Setup")
	const doneButton = backupCodesContainer.getByRole('button', { name: /^done$/i });
	await expect(doneButton).toBeEnabled();
	await doneButton.click();
	logCheckpoint('Clicked Done to confirm codes stored.');

	// Wait for return to overview with success message
	const successMessage = page.getByTestId('success-message');
	await expect(successMessage).toBeVisible({ timeout: 10000 });
	await takeStepScreenshot(page, 'reset-codes-success');
	logCheckpoint('Success message visible on overview.');

	// Verify we're back on the overview (Change App button should be visible)
	const changeAppButton = page.getByRole('button').filter({ hasText: /change.*app/i });
	await expect(changeAppButton).toBeVisible({ timeout: 5000 });
	logCheckpoint('Back on 2FA overview with Change App button.');

	// ========================================================================
	// PHASE 6: Logout
	// ========================================================================

	// The log out button stands on the start page of Settings.
	await closeTimelineSettings(page);
	await openTimelineSettings(page);
	await page.getByTestId('tl-set-logout').click();
	await expectSignedOutTimeline(page);
	await takeStepScreenshot(page, 'logged-out');
	logCheckpoint('Logged out.');

	// ========================================================================
	// PHASE 7: Login with one of the new backup codes
	// ========================================================================

	await openSignupInterface(page, 30000);

	// Click Login tab to switch from signup to login view
	const loginTabRelogin = page.getByTestId('tab-login');
	await expect(loginTabRelogin).toBeVisible({ timeout: 10000 });
	await loginTabRelogin.click();
	logCheckpoint('Opened login dialog after logout.');

	// Enter email
	const emailInputRelogin = page.locator('#login-email-input');
	await expect(emailInputRelogin).toBeVisible({ timeout: 10000 });
	await emailInputRelogin.fill(OPENMATES_TEST_ACCOUNT_EMAIL);
	await page.locator('#login-continue-button').click();
	logCheckpoint('Submitted email for re-login.');

	// Enter password first. The OTP field appears only after /login confirms that
	// 2FA is required; /lookup stays generic for anti-enumeration.
	const passwordInputRelogin = page.locator('#login-password-input');
	await expect(passwordInputRelogin).toBeVisible({ timeout: 15000 });
	await passwordInputRelogin.fill(OPENMATES_TEST_ACCOUNT_PASSWORD);
	logCheckpoint('Filled password for re-login.');
	const loginSubmitButton = page.locator('#login-submit-button');
	await expect(loginSubmitButton).toBeVisible();
	await loginSubmitButton.click();
	logCheckpoint('Submitted password to reveal backup-code prompt.');

	const tfaInputRelogin = page.locator('#login-otp-input');
	await expect(tfaInputRelogin).toBeVisible({ timeout: 15000 });
	await takeStepScreenshot(page, 'tfa-prompt-relogin');
	logCheckpoint('TFA input visible after password submission.');

	// Switch to backup code mode using the toggle button
	const backupModeButton = page.getByTestId('login-with-backup-code');
	await expect(backupModeButton).toBeVisible();
	await backupModeButton.click();
	await takeStepScreenshot(page, 'backup-mode-active');
	logCheckpoint('Switched to backup code mode.');

	// Enter the first backup code from the ones we captured in Phase 4
	const backupCodeToUse = backupCodes[0];
	logCheckpoint('Using backup code for login.', {
		code: `${backupCodeToUse.slice(0, 5)}*****`
	});

	const backupCodeInput = page.getByTestId('login-backup-code-input');
	await expect(backupCodeInput).toBeVisible();
	await backupCodeInput.fill(backupCodeToUse);
	await takeStepScreenshot(page, 'backup-code-entered');
	logCheckpoint('Entered backup code.');

	// Submit login with password + backup code
	const backupCodeSubmitButton = page.getByTestId('login-backup-code-submit-button');
	await expect(backupCodeSubmitButton).toBeVisible();
	await backupCodeSubmitButton.click();
	logCheckpoint('Submitted login with backup code.');

	// Wait for successful login - verify authenticated state
	await expectSignedInTimeline(page);
	await takeStepScreenshot(page, 'login-success-backup-code');
	logCheckpoint('Login successful with new backup code! Test complete.');

	// Verify no missing translations on the settings page
	await assertNoMissingTranslations(page);
	logCheckpoint('No missing translations detected.');
});
