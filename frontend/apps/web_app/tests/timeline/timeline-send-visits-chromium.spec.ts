/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=typed messages only, no sound is played or recorded
/**
 * Twenty fresh visits in a row in Chromium, each with a message sent as soon as the field can
 * be used: every one is checked and goes out, none is refused, and the name stays on the device.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { VISITS_MS, manyVisits } = require('./helpers/early-send');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');

const { email, password, otpKey } = getTestAccount();

test.describe.configure({ retries: 0 });
// The chat protocol that the development server runs; this also proves that it is on.
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-send-visits-chromium.spec.ts'));

// contract-test: tooling
test('timeline: twenty fresh visits, each sent at once, none refused', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(VISITS_MS);
	skipWithoutCredentials(test, email, password, otpKey);
	await page.setViewportSize({ width: 390, height: 844 });
	await loginToTestAccount(page);
	await manyVisits(page, testInfo, 'visits-chromium');
});
