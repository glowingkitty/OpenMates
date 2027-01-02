/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=one card opens and closes, no sound is played or recorded
/**
 * In every drawn picture of a card that opens and closes on a laptop in Chromium, its picture keeps
 * its colours, and the finished screen never shows before the glide (helpers/open-frames.ts).
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { chromium } = require('@playwright/test');
const { test } = require('../helpers/cookie-audit');
const { opensWithoutFlash } = require('./helpers/open-frames');
const { LAPTOP } = require('./helpers/webkit-devices');

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('a card opens and closes without a flash on a laptop', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	await opensWithoutFlash(page, testInfo, LAPTOP, () => chromium.launch());
});
