/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/**
 * Tasks for a person who has none yet, in Safari's engine at iPhone, upright iPad and laptop size,
 * light and dark: the page says so in words, shows no error, and the menu of views leads to the timeline.
 */
export {};
import type { Browser } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { attachShot, openTimeline } = require('./helpers/shoot-state');
const { IPHONE, IPAD, LAPTOP, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');

const { email, password, otpKey } = getTestAccount();

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('timeline: Tasks says that there are no tasks yet', async () => {
	test.setTimeout(12 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	const safari: Browser = await launchWebkit();
	try {
		for (const device of [IPHONE, IPAD, LAPTOP]) {
			const { context, page } = await signedInDevice(safari, device);
			for (const theme of ['light', 'dark']) {
				await openTimeline(page, `view=tasks&theme=${theme}`, 'tl-tasks');
				await expect(page.getByTestId('tl-tasks-none')).toHaveText('No tasks yet', { timeout: 60_000 });
				await expect(page.getByTestId('tl-tasks-error')).toHaveCount(0);
				// Nothing was finished earlier, so nothing offers to show it.
				await expect(page.getByTestId('tl-tasks-show-earlier')).toHaveCount(0);
				await attachShot(page, `tasks-none-${device.name}-${theme}`);
			}
			// Tasks is one of the main views: the way out is the menu of views, there is no back button.
			await page.getByTestId('tl-menu').click();
			await page.getByTestId('tl-view-timeline').click();
			await expect(page.getByTestId('tl-ready')).toHaveAttribute('data-view', 'timeline');
			await expect(page.getByTestId('tl-tasks')).toHaveCount(0);
			await context.close();
		}
	} finally {
		await safari.close();
	}
});
