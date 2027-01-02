/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=stored chats only, no sound is played or recorded
/** Pictures a person sent, at phone size: the walk and the owner's words are in helpers/sent-pictures.ts. */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { getTestAccount } = require('../signup-flow-helpers');
const { skipWithoutCredentials } = require('../helpers/env-guard');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { SENT_PICTURES_MS, sentPictures } = require('./helpers/sent-pictures');

const { email, password, otpKey } = getTestAccount();

// contract-test: tooling
test('a sent picture is only the picture, on a light ground when it is see-through', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(SENT_PICTURES_MS);
	skipWithoutCredentials(test, email, password, otpKey);
	await sentPictures(page, testInfo, () => loginToTestAccount(page));
});
