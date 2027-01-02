/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening stored chats, no sound is played or recorded
/**
 * An opened chat stands still from the moment it is seen, on an iPhone in Safari's engine. What is
 * looked at is described in helpers/chat-steady.ts; each device has a test machine of its own.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { standsStill } = require('./helpers/chat-steady');
const { IPHONE } = require('./helpers/webkit-devices');

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('an opened chat stands still from the moment it is seen, on an iPhone', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	await standsStill(page, testInfo, IPHONE);
});
