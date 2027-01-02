/*
@privacy-promise: cryptographic-erasure
Purpose: Verifies password signup, re-login with password only, and account deletion via password plus email OTP.
Architecture: Covers the signup route state machine and auth login flow from the deployed web app.
Architecture Doc: See docs/architecture/app-skills.md for async auth-related flow context.
Tests: N/A (this file is the Playwright E2E test entrypoint)
*/
/* eslint-disable @typescript-eslint/no-require-imports */
// proof-video: not_required reason=visual_smoke_not_needed
export {};
const { test, expect } = require('./helpers/cookie-audit');
const consoleLogs: string[] = [];
const networkActivities: string[] = [];
let signupEmailForCleanup: string | null = null;

test.beforeEach(async () => {
	consoleLogs.length = 0;
	networkActivities.length = 0;
	signupEmailForCleanup = null;
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo: any) => {
	if (testInfo.status !== 'passed') {
		console.log('\n--- DEBUG INFO ON FAILURE ---');
		console.log('\n[RECENT CONSOLE LOGS]');
		consoleLogs.slice(-20).forEach((log) => console.log(log));

		console.log('\n[RECENT NETWORK ACTIVITIES]');
		networkActivities.slice(-20).forEach((activity) => console.log(activity));
		console.log('\n--- END DEBUG INFO ---\n');
		await cleanupFailedSignupAccount(signupEmailForCleanup, console.log, {
			testFile: testInfo.file || 'signup-skip-2fa-flow.spec.ts'
		});
	}
});

const {
	createSignupLogger,
	archiveExistingScreenshots,
	createStepScreenshotter,
	setToggleChecked,
	validateSignupInviteIfRequired,
	cleanupFailedSignupAccount,
	getSignupTestDomain,
	buildSignupEmail,
	createSignupEmailClient,
	checkSignupEmailQuota,
	configureCloudSignupUiForCi,
	assertNoMissingTranslations,
	getTestAccount,
	getE2EDebugUrl
} = require('./signup-flow-helpers');
const { openTimelineSettings } = require('./helpers/timeline-settings');
const {
	openTimelineLogin,
	expectSignedInTimeline,
	expectSignedOutTimeline,
	openDeleteAccount,
	askFirstQuestion
} = require('./helpers/timeline-signup');
const { watchQuestionFrames } = require('./helpers/timeline-question-frames');
const { captureTestThumbnail, defineTestThumbnail } = require('./helpers/test-thumbnail');

const SIGNUP_TEST_EMAIL_DOMAINS = process.env.SIGNUP_TEST_EMAIL_DOMAINS;
const SIGNUP_THUMBNAIL = defineTestThumbnail({
	id: 'password-signup',
	focus: [{ testId: 'login-tabs' }],
	padding: 48
});

function deriveApiUrl(baseUrl: string): string {
	if (process.env.PLAYWRIGHT_TEST_API_URL) return process.env.PLAYWRIGHT_TEST_API_URL;
	if (!baseUrl) return 'https://api.dev.openmates.org';
	return baseUrl.replace('://app.', '://api.').replace('://www.', '://api.').replace('://openmates.org', '://api.openmates.org');
}

function sha256Base64(value: string): string {
	const nodeCrypto = require('crypto');
	return nodeCrypto.createHash('sha256').update(value).digest('base64');
}

function listenForDebugInfo(page: any): void {
	page.on('console', (msg: any) => {
		const timestamp = new Date().toISOString();
		consoleLogs.push(`[${timestamp}] [${msg.type()}] ${msg.text()}`);
	});

	page.on('request', (request: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] >> ${request.method()} ${request.url()}`);
	});

	page.on('response', (response: any) => {
		const timestamp = new Date().toISOString();
		networkActivities.push(`[${timestamp}] << ${response.status()} ${response.url()}`);
	});
}

/** A new address and name for the sign-up, and the test inbox. Skips the test when they are not configured. */
async function prepareSignupIdentity(context: any): Promise<any> {
	const signupDomain = getSignupTestDomain(SIGNUP_TEST_EMAIL_DOMAINS);
	test.skip(!signupDomain, 'SIGNUP_TEST_EMAIL_DOMAINS must include a test domain.');

	const emailClient = createSignupEmailClient();
	test.skip(!emailClient, 'A signup test inbox is required.');

	const quota = await checkSignupEmailQuota();
	test.skip(!quota.available, `Email quota reached (${quota.current}/${quota.limit}).`);

	if (!signupDomain) {
		throw new Error('Missing signup test domain after skip guard.');
	}

	const { waitForMessage, extractSixDigitCode } = emailClient!;

	await context.grantPermissions(['clipboard-read', 'clipboard-write']);

	const signupEmail = buildSignupEmail(signupDomain);
	signupEmailForCleanup = signupEmail;
	// For Gmail +alias emails (openmates.e2e+apr121910@gmail.com), extract only
	// the time-based part after '+' as the username, since '+' may not be valid
	// in usernames and the base part would collide across runs.
	const emailLocal = signupEmail.split('@')[0];
	const signupUsername = emailLocal.includes('+') ? emailLocal.split('+')[1] : emailLocal;
	const signupPassword = 'SignupTest!234Secure';
	return { signupEmail, signupUsername, signupPassword, waitForMessage, extractSixDigitCode };
}

/** Closes the "new version available" notification when it is shown. */
async function dismissVersionBanner(page: any): Promise<void> {
	const versionBanner = page.getByTestId('notification');
	if (await versionBanner.isVisible({ timeout: 2000 }).catch(() => false)) {
		const dismissBtn = page.getByRole('button', { name: /dismiss notification/i });
		if (await dismissBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
			await dismissBtn.click();
			await page.waitForTimeout(500);
		}
	}
}

/** From the open sign-up form to the finished password account. */
async function signUpWithPassword(page: any, identity: any, logStep: (message: string) => void): Promise<void> {
	const { signupEmail, signupUsername, signupPassword, waitForMessage, extractSixDigitCode } = identity;
	await validateSignupInviteIfRequired(page, logStep);

	const emailInput = page.locator('input[type="email"][autocomplete="email"]');
	const usernameInput = page.locator('input[autocomplete="username"]');
	await expect(emailInput).toBeVisible({ timeout: 10000 });
	await expect(usernameInput).toBeVisible({ timeout: 10000 });
	await emailInput.fill(signupEmail);
	await usernameInput.fill(signupUsername);

	const termsToggle = page.locator('#terms-agreed-toggle');
	const privacyToggle = page.locator('#privacy-agreed-toggle');
	await setToggleChecked(termsToggle, true);
	await setToggleChecked(privacyToggle, true);

	const emailRequestedAt = new Date().toISOString();
	await page.getByRole('button', { name: /create new account/i }).click();

	const openMailLink = page.getByRole('link', { name: /open mail app/i });
	await expect(openMailLink).toBeVisible({ timeout: 10000 });

	const confirmEmailMessage = await waitForMessage({
		sentTo: signupEmail,
		receivedAfter: emailRequestedAt
	});
	const emailCode = extractSixDigitCode(confirmEmailMessage);
	expect(emailCode, 'Expected a 6-digit email confirmation code.').toBeTruthy();

	const confirmEmailInput = page.locator('input[inputmode="numeric"][maxlength="6"]');
	await confirmEmailInput.fill(emailCode);

	const passwordOption = page.locator('#signup-password-option');
	await expect(passwordOption).toBeVisible({ timeout: 10000 });
	await passwordOption.click();

	const passwordInputs = page.locator('input[autocomplete="new-password"]');
	await expect(passwordInputs).toHaveCount(2);
	await passwordInputs.nth(0).fill(signupPassword);
	await passwordInputs.nth(1).fill(signupPassword);

	await page.locator('#signup-password-continue').click();
}

// contract-test: direct surface=gui.web assertions=auth.lookup.anti-enumeration
test('lookup response does not reveal whether an account exists', async ({ request }: { request: any }) => {
	const { email: existingEmail } = getTestAccount();
	test.skip(!existingEmail, 'OPENMATES_TEST_ACCOUNT_EMAIL is required for enumeration protection check.');

	const baseUrl = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
	const apiUrl = deriveApiUrl(baseUrl);
	const origin = new URL(baseUrl).origin;
	const nonce = Date.now().toString(36);
	const missingEmail = `missing-${nonce}@enumeration.invalid`;

	async function lookup(email: string) {
		const response = await request.post(`${apiUrl}/v1/auth/lookup`, {
			headers: { Origin: origin },
			data: {
				hashed_email: sha256Base64(email.trim().toLowerCase()),
				stay_logged_in: false
			}
		});
		expect(response.ok(), `lookup request for ${email} should succeed`).toBeTruthy();
		return response.json();
	}

	const existingFirst = await lookup(existingEmail);
	const existingSecond = await lookup(existingEmail);
	const missingFirst = await lookup(missingEmail);
	const missingSecond = await lookup(missingEmail);

	const publicShape = (body: Record<string, unknown>) => ({
		login_method: body.login_method,
		available_login_methods: body.available_login_methods,
		tfa_app_name: body.tfa_app_name ?? null,
		tfa_enabled: body.tfa_enabled,
		stay_logged_in: body.stay_logged_in
	});

	expect(publicShape(existingFirst)).toEqual(publicShape(missingFirst));
	expect(existingFirst.user_email_salt).toEqual(existingSecond.user_email_salt);
	expect(missingFirst.user_email_salt).toEqual(missingSecond.user_email_salt);
});

/** Counts the drawn frames that show the timeline's suggestions while the start picture is not there. */
async function watchForEarlyIdeas(page: any): Promise<void> {
	await page.evaluate(() => {
		const seen = window as unknown as { earlyIdeas: number };
		seen.earlyIdeas = 0;
		const look = (): void => {
			const signedIn = document.querySelector('[data-phase="signedIn"]') !== null;
			const started = document.querySelector('[data-testid="tl-first-line"]') !== null;
			if (signedIn && !started && document.querySelector('[data-testid="tl-idea"]')) seen.earlyIdeas++;
			if (!signedIn || !started) requestAnimationFrame(look);
		};
		requestAnimationFrame(look);
	});
}
const earlyIdeas = (page: any): Promise<number | undefined> => page.evaluate(() => (window as unknown as { earlyIdeas?: number }).earlyIdeas);

// contract-test: direct surface=gui.web assertions=auth.signup.current-flow,auth.signup.access-gates,auth.login.method-convergence,auth.session.lifecycle
test('completes password signup, login with password, and delete account via email OTP', async ({
	page,
	context,
	request
}: {
	page: any;
	context: any;
	request: any;
}, testInfo: any) => {
	const frames = watchQuestionFrames(page);
	listenForDebugInfo(page);

	test.slow();
	// GHA runners are slower — increase from 360s to 480s for comfortable margin.
	test.setTimeout(480000);

	const logSignupCheckpoint = createSignupLogger('SIGNUP_PASSWORD_FLOW');
	const takeStepScreenshot = createStepScreenshotter(logSignupCheckpoint, {
		filenamePrefix: 'password-signup'
	});

	await archiveExistingScreenshots(logSignupCheckpoint);

	const identity = await prepareSignupIdentity(context);
	const { signupEmail, signupPassword, waitForMessage, extractSixDigitCode } = identity;
	const adminApiKey = process.env.OPENMATES_TEST_ACCOUNT_API_KEY;

	await configureCloudSignupUiForCi(page);
	await page.goto(getE2EDebugUrl('/'));

	await dismissVersionBanner(page);

	// The visitor's page leads to the login, whose tabs lead to sign-up.
	await openTimelineLogin(page);
	await page.getByTestId('login-tabs').getByRole('button', { name: /sign up/i }).click();
	await captureTestThumbnail(page, testInfo, SIGNUP_THUMBNAIL);
	await takeStepScreenshot(page, 'signup-first-step');
	await assertNoMissingTranslations(page);
	await takeStepScreenshot(page, 'basics-step');

	await watchForEarlyIdeas(page);
	await signUpWithPassword(page, identity, logSignupCheckpoint);
	// The finished sign-up leads to the signed-in timeline.
	await expectSignedInTimeline(page);
	await expect(page.getByTestId('tl-first-question').first()).toBeVisible({ timeout: 30000 });
	expect(await earlyIdeas(page), 'the suggestions are not shown before the start picture').toBe(0);
	await takeStepScreenshot(page, 'chat-after-signup');

	if (adminApiKey) {
		const baseUrl = process.env.PLAYWRIGHT_TEST_BASE_URL || 'https://app.dev.openmates.org';
		const apiUrl = deriveApiUrl(baseUrl);
		const lifecycleContactResponse = await request.post(`${apiUrl}/v1/auth/verify_signup_lifecycle_contact`, {
			headers: {
				Authorization: `Bearer ${adminApiKey}`,
				'Content-Type': 'application/json'
			},
			data: {
				hashed_email: sha256Base64(signupEmail.trim().toLowerCase()),
				expected_email: signupEmail,
				test_file: 'signup-skip-2fa-flow.spec.ts'
			}
		});
		const lifecycleContactBody = await lifecycleContactResponse.json().catch(() => ({}));
		expect(lifecycleContactResponse.ok(), JSON.stringify(lifecycleContactBody)).toBeTruthy();
		expect(lifecycleContactBody).toMatchObject({
			success: true,
			row_exists: true,
			decrypt_matches: true,
			purpose: 'account_lifecycle',
			source: 'signup'
		});
		logSignupCheckpoint('Verified signup lifecycle contact email row.', {
			row_exists: lifecycleContactBody.row_exists,
			decrypt_matches: lifecycleContactBody.decrypt_matches,
			source: lifecycleContactBody.source
		});
	} else {
		logSignupCheckpoint('Skipped lifecycle contact verification because OPENMATES_TEST_ACCOUNT_API_KEY is unavailable.');
	}

	// A new person can ask right away.
	await askFirstQuestion(page, 'How do I keep fresh basil alive in the kitchen?', { reload: false, frames });
	await takeStepScreenshot(page, 'first-question');

	// Logout
	await openTimelineSettings(page);
	await page.getByTestId('tl-set-logout').click();
	await expectSignedOutTimeline(page);
	await takeStepScreenshot(page, 'logged-out');
	await page.goto(getE2EDebugUrl('/'));
	await page.waitForLoadState('load');

	// Dismiss version banner again if it reappeared after logout
	await dismissVersionBanner(page);

	// Login with password only (no OTP expected)
	await openTimelineLogin(page);

	// Switch to Login tab (dialog may default to Sign up tab after a fresh signup)
	const loginTab = page.getByTestId('tab-login');
	if (await loginTab.isVisible({ timeout: 3000 }).catch(() => false)) {
		await loginTab.click();
		await page.waitForTimeout(500);
	}

	const emailLastUsedHint = page.getByTestId('last-used-auth-method-email');
	if (await emailLastUsedHint.isVisible({ timeout: 3000 }).catch(() => false)) {
		await expect(page.getByTestId('last-used-auth-method-passkey')).not.toBeVisible();
		await page.getByTestId('clear-last-used-auth-method').click();
		await expect(emailLastUsedHint).not.toBeVisible();
		await expect(page.getByTestId('clear-last-used-auth-method')).not.toBeVisible();
		logSignupCheckpoint('Verified and cleared email/password last-used hint.');
	} else {
		logSignupCheckpoint('Email/password last-used hint was not present; continuing with explicit login.');
	}

	// Use broader selector to handle both login dialog variants (name="username" or id="login-email-input").
	const emailInputRelogin = page.locator('#login-email-input, input[type="email"][name="username"]').first();
	await expect(emailInputRelogin).toBeVisible({ timeout: 10000 });
	await emailInputRelogin.fill(signupEmail);
	await page.getByRole('button', { name: /continue|next/i }).click();

	const passwordInputRelogin = page.locator('#login-password-input');
	await expect(passwordInputRelogin.first()).toBeVisible({ timeout: 10000 });
	await passwordInputRelogin.first().fill(signupPassword);

	await expect(page.locator('#login-otp-input').first()).not.toBeVisible();

	const loginSubmitButton = page.locator('button[type="submit"]', { hasText: /log in|login/i });
	await expect(loginSubmitButton).toBeVisible({ timeout: 10000 });
	await loginSubmitButton.click();

	await expectSignedInTimeline(page);
	await takeStepScreenshot(page, 'relogin-success');
	await assertNoMissingTranslations(page);
	logSignupCheckpoint('Re-login with password completed. No 2FA/OTP was requested.');

	// ─── STEP: Delete Account via password and Email OTP ────────────────────────
	// Navigate to settings > account > delete account.
	// Password-only users (no 2FA, no passkey) re-enter their password and then
	// confirm the emailed one-use code in the current session.

	await openDeleteAccount(page);
	await expect(page.getByTestId('delete-account-container')).toBeVisible();
	await takeStepScreenshot(page, 'delete-account');
	logSignupCheckpoint('Opened delete account settings.');

	// Confirm data deletion checkbox to enable deletion.
	const deleteConfirmToggle = page
		.getByTestId('delete-account-container').locator('input[type="checkbox"]')
		.first();
	await expect(deleteConfirmToggle).toBeAttached({ timeout: 10000 });
	await setToggleChecked(deleteConfirmToggle, true);
	await takeStepScreenshot(page, 'delete-account-confirmed');
	logSignupCheckpoint('Confirmed delete account data warning.');

	// Click delete button — should request the password before email OTP.
	await page.getByTestId('delete-account-container').getByTestId('delete-button').click();
	const authModal = page.getByTestId('auth-modal');
	await expect(authModal).toBeVisible({ timeout: 10000 });
	const deletePasswordSection = authModal.locator('.auth-password');
	await expect(deletePasswordSection).toBeVisible({ timeout: 10000 });
	await deletePasswordSection.getByTestId('password-input').fill(signupPassword);
	const deleteEmailRequestedAt = new Date().toISOString();
	await deletePasswordSection.getByTestId('auth-btn').click();
	await takeStepScreenshot(page, 'delete-account-auth-email-otp');

	// Verify this is the email OTP flow (not 2FA or passkey).
	const emailOtpSection = authModal.getByTestId('auth-email-otp');
	await expect(emailOtpSection).toBeVisible({ timeout: 10000 });
	logSignupCheckpoint('Password re-entry sent a one-use email code (no 2FA, no passkey).');

	// Verify no 2FA input is shown.
	const twoFactorSection = authModal.getByTestId('auth-2fa');
	await expect(twoFactorSection).not.toBeVisible();

	// Wait for the OTP input after the password-backed code request.
	const deleteOtpInput = emailOtpSection.locator('input[inputmode="numeric"]');
	await expect(deleteOtpInput).toBeVisible({ timeout: 10000 });
	await takeStepScreenshot(page, 'delete-account-otp-input');

	// Get the verification code from the configured test inbox.
	const deleteVerificationMessage = await waitForMessage({
		sentTo: signupEmail,
		receivedAfter: deleteEmailRequestedAt
	});
	const deleteVerificationCode = extractSixDigitCode(deleteVerificationMessage);
	expect(
		deleteVerificationCode,
		'Expected a 6-digit action verification code for deletion.'
	).toBeTruthy();
	logSignupCheckpoint('Received action verification email with code.');

	// Enter the 6-digit code (auto-submits on 6th digit).
	await deleteOtpInput.fill(deleteVerificationCode);
	logSignupCheckpoint('Entered action verification code to confirm deletion.');

	// After the deletion nobody is signed in and the login can be reached.
	await expectSignedOutTimeline(page);
	await takeStepScreenshot(page, 'delete-account-redirected');
	logSignupCheckpoint('Account deleted, nobody is signed in.');

	logSignupCheckpoint(
		'Password signup + password login + password/email account deletion flow completed successfully.',
		{ signupEmail }
	);
});

// contract-test: direct surface=gui.web assertions=projects.items.quick-create
test('the addresses for a first file lead a visitor to the start page', async ({ page }: { page: any }) => {
	listenForDebugInfo(page);
	for (const address of ['/new', '/new/doc', '/new/sheet', '/new/slides', '/new/code']) {
		await page.goto(address, { waitUntil: 'domcontentloaded' });
		await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).hash, { timeout: 30000 }).toBe('/');
		await openTimelineLogin(page);
	}
});
