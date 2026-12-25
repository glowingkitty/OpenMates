/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/** A tapped question of the first screen, tapped twice by accident, becomes one card (laptop); see helpers/first-screen.ts. */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { tappedQuestion } = require('./helpers/first-screen');

const { email, password, otpKey } = getTestAccount();

// contract-test: tooling
test('timeline: a tapped question of a new account becomes one card (laptop)', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await tappedQuestion(page, testInfo, 'laptop', { width: 1280, height: 800 });
});
