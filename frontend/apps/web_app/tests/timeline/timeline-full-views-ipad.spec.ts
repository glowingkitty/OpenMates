/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=opening stored results, no sound is played or recorded
/**
 * The app's full screen views in the timeline's common frame on an upright iPad, in Safari's engine. What is
 * checked stands in helpers/full-views.ts. The results are stored by a client; no inference runs.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { fullViewsOpenOn } = require('./helpers/full-views');
const { IPAD } = require('./helpers/webkit-devices');

test.describe.configure({ retries: 0 });

// contract-test: tooling
test('timeline: full screen views open in the common frame on an upright iPad', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	await fullViewsOpenOn(IPAD, page, testInfo);
});
