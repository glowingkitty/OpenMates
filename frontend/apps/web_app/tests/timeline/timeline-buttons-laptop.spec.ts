/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/** Timeline interface (/dev/timeline): no button leads to nothing on a laptop (helpers/press-buttons.ts). */
export {};
import type { Browser, Page } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { pressEveryButton } = require('./helpers/press-buttons');
const { LAPTOP } = require('./helpers/webkit-devices');

const { email, password, otpKey } = getTestAccount();

test.describe.configure({ retries: 0 });
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-buttons-laptop.spec.ts'));

// contract-test: tooling
test('timeline: every button leads somewhere on a laptop', async ({ page, browser }: { page: Page; browser: Browser }) => {
	test.setTimeout(19 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await loginToTestAccount(page);
	await pressEveryButton(page, browser, LAPTOP);
});
