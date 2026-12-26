/*
Purpose: Cheap pre-flight smoke check that asserts the three critical dev
         pages (root, /login, /signup) load and render their key DOM markers.
Architecture: Runs from the hourly dev-smoke local-cron flow (OPE-349) before
              the heavier signup + chat specs. Mirror of prod-smoke-reachability
              — kept as a separate file so failures in this spec are clearly
              labelled "dev" in Playwright reports + Discord alerts.
Tests: N/A (this file is the Playwright E2E test entrypoint).

The three checks intentionally use ONLY data-testid and aria role selectors —
no CSS classes — per .claude/rules/testing.md. Any single failure here means
something is so broken on dev that running the other hourly specs would just
produce noise.
*/
/* eslint-disable @typescript-eslint/no-require-imports */
export {};
const { test, expect } = require('../helpers/cookie-audit');
const { openTimelineLogin } = require('../helpers/timeline-signup');
const { expectTimelineShell } = require('../helpers/timeline-settings');
// PLAYWRIGHT_TEST_BASE_URL is wired by the hourly dev runner to the dev server
// (e.g. https://app.dev.openmates.org). A missing value would silently let the
// spec hit localhost — fail loudly so misconfigured cron jobs surface immediately.
const DEV_BASE_URL = process.env.PLAYWRIGHT_TEST_BASE_URL || '';
test.beforeAll(() => {
	if (!DEV_BASE_URL) {
		throw new Error('PLAYWRIGHT_TEST_BASE_URL must be set for dev-smoke specs.');
	}
});

// contract-test: infrastructure
test('dev reachability: root page loads with a way to login and signup', async ({ page }: { page: any }) => {
	const response = await page.goto('/');
	expect(response, 'Navigation to / must return a response').toBeTruthy();
	expect(response!.ok(), `Expected 2xx for ${DEV_BASE_URL}/, got ${response!.status()}`).toBe(true);

	// The way to login and signup works for a visitor; that it reacts doubles as
	// proof the SvelteKit shell hydrated.
	await expectTimelineShell(page);
	await openTimelineLogin(page);
});

// contract-test: infrastructure
test('dev reachability: signup entry renders the login/signup tabs', async ({ page }: { page: any }) => {
	await page.goto('/');
	await openTimelineLogin(page);

	// login-tabs is a stable data-testid rendered by the signup interface —
	// its absence means the dialog failed to mount (critical signup regression).
	const loginTabs = page.getByTestId('login-tabs');
	await expect(loginTabs).toBeVisible({ timeout: 10000 });
	await expect(page.getByTestId('tab-login')).toBeVisible();
	// The signup tab label varies by locale, match via role.
	await expect(loginTabs.getByRole('button', { name: /sign up/i })).toBeVisible();
});

// contract-test: infrastructure
test('dev reachability: login tab shows email input', async ({ page }: { page: any }) => {
	await page.goto('/');
	await openTimelineLogin(page);

	const loginTab = page.getByTestId('tab-login');
	await expect(loginTab).toBeVisible({ timeout: 10000 });
	await loginTab.click();

	const emailInput = page.locator('#login-email-input');
	await expect(emailInput).toBeVisible({ timeout: 10000 });
	await expect(emailInput).toBeEditable();
});
