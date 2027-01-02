/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening and closing only, no sound is played or recorded
/**
 * Pulling the conversation up and down with a finger, at iPhone and iPad size. Chromium, with
 * touches made by the browser's own input; the same steps run in WebKit in
 * timeline-conversation-touch-webkit.spec.ts.
 */
import type { Page, TestInfo } from '@playwright/test';
import { openTimeline } from './helpers/call-conversation';
import { fingerInChromium } from './helpers/pull';
import { pullSteps, TOUCH_DEVICES } from './helpers/pull-steps';

const { test } = require('../helpers/cookie-audit');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

for (const device of TOUCH_DEVICES) {
	test.describe(device.name, () => {
		test.use({ viewport: device.size, hasTouch: true });
		// contract-test: tooling
		test(`a finger pulls the conversation up and down (${device.name})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
			test.setTimeout(180_000);
			await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
			await openTimeline(page, 'light');
			await pullSteps(page, testInfo, device.name, fingerInChromium);
		});
	});
}
