/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/** Timeline interface (/dev/timeline): buttons that once did nothing or led to an empty screen, in Safari's engine at upright iPad size. */
export {};
import type { Page } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { deadPresses } = require('./helpers/dead-presses');
const { IPAD } = require('./helpers/webkit-devices');

test.describe.configure({ retries: 0 });
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-dead-presses-ipad.spec.ts'));

// contract-test: tooling
test('timeline: every one of these presses does what it says, upright iPad size', async ({ page }: { page: Page }) => {
	await deadPresses(page, IPAD);
});
