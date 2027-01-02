/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=the microphone and the loudspeaker are measured in the page itself, no recorded track
/**
 * A call on the timeline of a phone in Safari's engine (and in Chromium), with a synthetic microphone,
 * with and without an echo of the loudspeaker in it. Local stack without provider keys: the safety
 * check of an answer cannot run there, so its voice is stopped, as it must be. This spec shows that the
 * call starts, listens, loads its speech detector (iOS refused the 4 GB shared memory it asked for,
 * voiceCallDetectorMemory.ts) and leaves the answer in a chat of its own. That the voice is heard to its
 * end and the picture is there is judged only by 'ten calls in the engine of Safari' in
 * real-inference-web-voice-processing.spec.ts.
 */
export {};
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestInfo } from '@playwright/test';
import { type Engine, type Echo, loadClip, openPhone } from './helpers/safari-call';
import { oneCall, openCallPage } from './helpers/safari-call-run';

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
	test(`a call on a phone, ${name}: it starts, listens and leaves the answer in its own chat`, async ({}, testInfo: TestInfo) => {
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

			expect(result.questions, 'one question was asked').toBe(1);
			if (echo) {
				// The next call on the same page starts empty and works as well.
				const second = await oneCall(page, `${name}, second call`, 'ramen', { from: 0.75, seconds: 2 });
				expect(second.pictureChatId).not.toBe(result.pictureChatId);
				expect(second.questions, 'one question was asked').toBe(1);
			}
			expect(consoleLines.filter((line) => line.includes('Local speech detection unavailable')), 'the speech detector loaded').toEqual([]);
			expect(result.detectorReady, 'the speech detector worker said ready').toBeGreaterThan(0);
			expect(result.detectorFailed).toBe(0);
			expect(result.cardText, 'the card of this call, not of an earlier chat').toMatch(/ramen/i);
		} finally {
			await context.close();
			await browser.close();
		}
	});
}
