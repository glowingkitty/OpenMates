/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/** A visitor without an account asks, reads on and is led to the login (laptop); see helpers/visitor.ts. */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { visit, visitInTheEvening, visitUsedUp } = require('./helpers/visitor');

const SIZE = { width: 1280, height: 800 };

// contract-test: tooling
test('timeline: a visitor asks without an account (laptop)', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	await visit(page, testInfo, 'laptop', SIZE);
});

// contract-test: tooling
test('timeline: a visitor whose free questions are used up keeps the first screen (laptop)', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(4 * 60_000);
	await visitUsedUp(page, testInfo, 'laptop', SIZE);
});

// contract-test: tooling
test('timeline: a visitor sees the first screen in the morning and the evening as well (laptop)', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(6 * 60_000);
	await visitInTheEvening(page, testInfo, 'laptop', SIZE);
});
