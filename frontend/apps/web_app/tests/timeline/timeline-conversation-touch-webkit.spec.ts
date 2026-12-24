/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening and closing only, no sound is played or recorded
/**
 * The steps of timeline-conversation-touch.spec.ts in WebKit, the engine of Safari and of the
 * iPhone app. Taps come from the browser; the pulls are touch events made by the test, because
 * Playwright cannot move a finger in WebKit. A real iPad is not part of this proof.
 */
import type { Page, TestInfo } from '@playwright/test';
import { openTimeline } from './helpers/call-conversation';
import { eventsInWebKit } from './helpers/pull';
import { pullSteps, TOUCH_DEVICES } from './helpers/pull-steps';

const { test, expect } = require('../helpers/cookie-audit');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('../helpers/webkit-local-cookies');

test.use({ browserName: 'webkit', launchOptions: { args: [] } });

for (const device of TOUCH_DEVICES) {
	test.describe(device.name, () => {
		test.use({ viewport: device.size, hasTouch: true });
		// contract-test: tooling
		test(`a finger pulls the conversation up and down in WebKit (${device.name})`, async (
			{ page, browserName }: { page: Page; browserName: string },
			testInfo: TestInfo
		) => {
			test.setTimeout(180_000);
			expect(browserName).toBe('webkit');
			await keepAuthCookiesOnPlainHttpWebKit(page.context(), browserName);
			await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
			await openTimeline(page, 'light');
			await pullSteps(page, testInfo, device.name, eventsInWebKit);
		});
	});
}
