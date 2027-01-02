/**
 * The welcome card of the timeline: somebody signed out first sees "Create account", "Log in" and,
 * where free questions are offered, "Look around first". The forms behind it are the app's own.
 */
import type { Page } from '@playwright/test';

/** Ends at the login with its two tabs; taps "Log in" where the welcome card stands before it. */
export async function passWelcomeCard(page: Page, timeout = 30000): Promise<void> {
	const tabs = page.getByTestId('tab-login');
	const logIn = page.getByTestId('tl-welcome-login');
	await tabs.or(logIn).first().waitFor({ state: 'visible', timeout });
	if (await logIn.isVisible()) await logIn.click();
	await tabs.waitFor({ state: 'visible', timeout });
}
