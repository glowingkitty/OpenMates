/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * Twenty fresh visits in a row in Safari's engine, each with a message sent as soon as the field can
 * be used: every one is checked and goes out, none is refused, and the name stays on the device.
 */
export {};
import type { Browser, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { IPHONE, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');
const { VISITS_MS, manyVisits } = require('./helpers/early-send');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');

const { email, password, otpKey } = getTestAccount();

test.describe.configure({ retries: 0 });
// The chat protocol that the development server runs; this also proves that it is on.
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-send-visits-webkit.spec.ts'));

// contract-test: tooling
// eslint-disable-next-line no-empty-pattern -- Playwright demands a pattern here; the page is of another engine
test("timeline: twenty fresh visits in Safari's engine, none refused", async ({}, testInfo: TestInfo) => {
	test.setTimeout(VISITS_MS);
	skipWithoutCredentials(test, email, password, otpKey);
	const browser: Browser = await launchWebkit();
	try {
		const { context, page } = await signedInDevice(browser, IPHONE);
		await manyVisits(page, testInfo, 'visits-webkit', process.env.PLAYWRIGHT_TEST_BASE_URL || '');
		await context.close();
	} finally {
		await browser.close();
	}
});
