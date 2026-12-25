/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/** The first screen of a new account and its change into the first card (laptop); see helpers/first-screen.ts. */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { firstQuestion } = require('./helpers/first-screen');

const { email, password, otpKey } = getTestAccount();

// contract-test: tooling
test('timeline: the first question of a new account becomes the first card (laptop)', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	skipWithoutCredentials(test, email, password, otpKey);
	await firstQuestion(page, testInfo, 'laptop', { width: 1280, height: 800 });
});
