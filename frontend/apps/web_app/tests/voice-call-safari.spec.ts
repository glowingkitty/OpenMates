/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=the microphone and the loudspeaker are measured in the page itself, no recorded track
/**
 * A call on the timeline of a phone in Safari's engine (and in Chromium), with a synthetic
 * microphone, with and without an echo of the loudspeaker in the microphone. Local stack, no
 * provider keys: the answer is the mocked one. The real-voice variant that repeats this call is
 * a case of real-inference-web-voice-processing.spec.ts (only that one gets the providers).
 * A call counts as good only when its answer is heard to its end and a picture stands on the
 * chat's card (helpers/safari-call-run.ts). The speech detector must load in both engines:
 * iOS refused the 4 GB shared memory it asked for (voiceCallDetectorMemory.ts).
 */
export {};
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestInfo } from '@playwright/test';
import { type Engine, type Echo, loadClip, openPhone } from './helpers/safari-call';
import { LIMITS, oneCall, openCallPage } from './helpers/safari-call-run';

const { test, expect } = require('./helpers/cookie-audit');
const { skipWithoutCredentials } = require("./helpers/env-guard");
const { getTestAccount } = require('./signup-flow-helpers');

const { email, password, otpKey } = getTestAccount();
const VOICE_NOTE = join(__dirname, '..', 'static', 'store-examples', 'transcription-demo-voice-note.wav');
const ECHO: Echo = { delayMs: 150, gain: 0.35 };

test.describe.configure({ retries: 0 });

const variants: { engine: Engine; echo: Echo | null }[] = [
	{ engine: 'webkit', echo: null },
	{ engine: 'webkit', echo: ECHO },
	{ engine: 'chromium', echo: null }
];

for (const { engine, echo } of variants) {
	const name = `${engine}${echo ? ' with an echo' : ''}`;
	// contract-test: tooling
	// eslint-disable-next-line no-empty-pattern -- the page belongs to another engine than the fixture's
	test(`a call on a phone, ${name}: the answer is heard to its end, a picture stands on the card`, async ({}, testInfo: TestInfo) => {
		test.setTimeout(420_000);
		skipWithoutCredentials(test, email, password, otpKey);
		const { browser, context, page } = await openPhone(engine, echo);
		const consoleLines: string[] = [];
		page.on('console', (message) => consoleLines.push(message.text()));
		try {
			await openCallPage(page);
			await loadClip(page, 'ramen', readFileSync(VOICE_NOTE));
			const result = await oneCall(page, name, 'ramen', { from: 0.75, seconds: 2 });
			await testInfo.attach('call-result', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
			await testInfo.attach('phone-after-call', { body: await page.screenshot(), contentType: 'image/png' });

			expect(consoleLines.filter((line) => line.includes('Local speech detection unavailable')), 'the speech detector loaded').toEqual([]);
			expect(result.detectorReady, 'the speech detector worker said ready').toBeGreaterThan(0);
			expect(result.why, `heard at least ${LIMITS.minHeardSeconds}s, no long gap, to its end, with its picture`).toEqual([]);
		} finally {
			await context.close();
			await browser.close();
		}
	});
}
