/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=stored chats only, no sound is played or recorded
/** Pictures a person sent in Safari's engine at iPhone size; the same walk as timeline-sent-pictures.spec.ts. */
export {};
import type { Browser, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { IPHONE, launchWebkit, signedInDevice } = require('./helpers/webkit-devices');
const { SENT_PICTURES_MS, sentPictures } = require('./helpers/sent-pictures');

const { email, password, otpKey } = getTestAccount();

test.describe.configure({ retries: 0 });

// contract-test: tooling
// eslint-disable-next-line no-empty-pattern -- Playwright demands a pattern here; the page is of another engine
test("a sent picture is only the picture, in Safari's engine", async ({}, testInfo: TestInfo) => {
	test.setTimeout(SENT_PICTURES_MS);
	skipWithoutCredentials(test, email, password, otpKey);
	const browser: Browser = await launchWebkit();
	try {
		const { context, page } = await signedInDevice(browser, IPHONE);
		await sentPictures(page, testInfo, async () => {});
		await context.close();
	} finally {
		await browser.close();
	}
});
