/**
 * One call on the new timeline with several questions: every question gets its own answer, not only
 * the first one.
 *
 * The file name matters: CI gives the speech worker and the recorded voice only to
 * voice-call*.spec.ts.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
import { installNativeVoiceInput, nativeVoiceInput } from './helpers/voice-call-test-helpers';
import { DEVICES, openTimeline, picture, acknowledgeVoice } from './timeline/helpers/call-conversation';
import { ensureIsolatedRecoveryEpoch } from './helpers/recovery-epoch';
import type { Page, TestInfo } from '@playwright/test';

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) }, actionTimeout: 15_000, hasTouch: true });
test.describe.configure({ retries: 0 });

/** Which chat version each message named, in order; no words, no keys. */
function watchVersions(page: Page): string[] {
	const seen: string[] = [];
	const start = Date.now();
	page.on('websocket', (socket) => {
		const note = (way: string, payload: string | Buffer): void => {
			let frame: { type?: string; payload?: Record<string, unknown> };
			try {
				frame = JSON.parse(String(payload));
			} catch {
				return;
			}
			const body = JSON.stringify(frame.payload ?? {});
			const versions = [...body.matchAll(/"((?:expected_|committed_|new_)?messages_v)":(\d+)/g)].map((m) => `${m[1]}=${m[2]}`);
			const code = /"(?:code|state|status)":"([A-Za-z_]{1,40})"/.exec(body)?.[1] ?? '';
			if (versions.length || /recovery|admit|preflight|queued|typing|task/.test(frame.type ?? '')) {
				seen.push(`${((Date.now() - start) / 1000).toFixed(1)} ${way} ${frame.type} ${versions.slice(0, 6).join(' ')} ${code}`);
			}
		};
		socket.on('framesent', (frame) => note('sent', frame.payload));
		socket.on('framereceived', (frame) => note('got', frame.payload));
	});
	return seen;
}

// Answers are stored the way dev and production store them.
test.beforeAll(() => ensureIsolatedRecoveryEpoch('voice-call-timeline-turns.spec.ts', 'voice'));

// contract-test: tooling
test('every question of one call is answered', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(8 * 60_000);
	const versions = watchVersions(page);
	page.on('console', (message) => {
		if (/VoiceCall|RustCore|stale|version_conflict|predecessor/i.test(message.text())) versions.push(`console ${message.text().slice(0, 160)}`);
	});
	await page.setViewportSize(DEVICES[0].size);
	await installNativeVoiceInput(page);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	await acknowledgeVoice(page);
	await openTimeline(page, 'light');

	const bar = page.getByTestId('tl-call-bar');
	const line = page.getByTestId('tl-call-line');
	const said = page.getByTestId('tl-call-said').first();
	try {
		const admission = (): Promise<string> => page.evaluate(() => document.documentElement.dataset.rustCoreAdmit ?? 'none');
		// Diagnosis only: a refused start is written down with its reason, then tried again.
		for (const start of [1, 2, 3]) {
			versions.push(`start ${start} core before: ${await admission()}`);
			await page.getByTestId('tl-mic').tap();
			await expect(bar).toHaveAttribute('data-status', /live|error/, { timeout: 45_000 });
			if ((await bar.getAttribute('data-status')) === 'live') {
				// playwright-determinism: allow (a refusal can follow shortly after the call is live)
				await page.waitForTimeout(3_000);
			}
			versions.push(`start ${start} core after: ${await admission()}`);
			if ((await bar.count()) && (await bar.getAttribute('data-status')) === 'live') break;
			await expect(bar).toHaveCount(0, { timeout: 20_000 });
		}
		await expect(line).toContainText('Listening', { timeout: 20_000 });
		for (const question of [1, 2, 3]) {
			await expect.poll(async () => (await nativeVoiceInput(page)).speechReady).toBe(true);
			await page.evaluate(() =>
				(window as unknown as { __nativeVoiceInput: { play: (short: boolean) => void } }).__nativeVoiceInput.play(false)
			);
			if (question > 1) await expect(said, `question ${question} is heard`).toHaveAttribute('data-ai', 'false', { timeout: 90_000 });
			await expect(said, `question ${question} is answered`).toHaveAttribute('data-ai', 'true', { timeout: 90_000 });
			await expect(said).toContainText('noodles', { timeout: 30_000 });
			await picture(page, testInfo, `answer-${question}`);
			// The spoken answer ends before the next question, as F2's real test did.
			await expect(page.getByTestId('tl-call-glow')).not.toHaveAttribute('data-mood', /speak|talk/, { timeout: 60_000 });
			// playwright-determinism: allow (the answer is stored after it is shown and nothing on the page tells when)
			await page.waitForTimeout(12_000);
		}
	} finally {
		await testInfo.attach('versions', { body: versions.join('\n'), contentType: 'text/plain' });
		testInfo.annotations.push({ type: 'versions', description: versions.slice(-140).join(' | ') });
	}
});
