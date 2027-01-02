/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=silent screens without sound
/** Timeline interface (/dev/timeline): the ideas to ask under "For you", in Safari's engine at laptop size. */
import type { Page } from '@playwright/test';

const { test } = require('../helpers/cookie-audit');
const { ensureIsolatedRecoveryEpoch } = require('../helpers/recovery-epoch');
const { askIdeas } = require('./helpers/for-you');
const { LAPTOP } = require('./helpers/webkit-devices');

test.describe.configure({ retries: 0 });
test.beforeAll(() => ensureIsolatedRecoveryEpoch('timeline/timeline-for-you-laptop.spec.ts'));

// contract-test: tooling
test('timeline: an idea under For you is asked once and the next one takes its place, laptop size', async ({ page }: { page: Page }) => {
	await askIdeas(page, LAPTOP, 8, 4);
});
