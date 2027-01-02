/**
 * The one-time voice notice on the timeline: it comes before the first call, and until it is
 * confirmed there is no microphone and no call connection. Cancelling starts nothing.
 *
 * The file name matters: CI gives the recorded voice only to voice-call*.spec.ts.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
import type { Page, TestInfo } from '@playwright/test';
import { installNativeVoiceInput } from './helpers/voice-call-test-helpers';
import { DEVICES, openTimeline, picture } from './timeline/helpers/call-conversation';

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) }, permissions: ['microphone'], actionTimeout: 15_000 });
test.describe.configure({ retries: 0 });

// contract-test: tooling
test('the voice notice comes before the first call', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(240_000);
	const calls: string[] = [];
	page.on('websocket', (socket) => {
		if (new URL(socket.url()).pathname === '/v1/voice-call') calls.push(socket.url());
	});
	await installNativeVoiceInput(page);
	await page.addInitScript(() => {
		const asked = window as unknown as { __microphoneAsked: number };
		asked.__microphoneAsked = 0;
		const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
		navigator.mediaDevices.getUserMedia = (constraints) => {
			asked.__microphoneAsked++;
			return ask(constraints);
		};
	});
	const microphoneAsked = (): Promise<number> =>
		page.evaluate(() => (window as unknown as { __microphoneAsked: number }).__microphoneAsked);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	// The isolated stack counts every test account as confirmed until this is reset (voice-call.spec.ts).
	const reset = await page.evaluate(async (apiUrl: string) => {
		const response = await fetch(`${apiUrl}/v1/settings/voice-processing-ack/fixture`, {
			method: 'POST',
			credentials: 'include',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ action: 'reset' })
		});
		return response.status;
	}, process.env.PLAYWRIGHT_TEST_API_URL!);
	expect(reset, 'an account that has not confirmed yet').toBe(200);

	const bar = page.getByTestId('tl-call-bar');
	const notice = page.getByTestId('tl-notices').getByTestId('notification').filter({ hasText: 'Before your first voice call' });
	for (const device of DEVICES) {
		await test.step(`cancelled: ${device.name}`, async () => {
			await page.setViewportSize(device.size);
			await openTimeline(page, 'light');
			await page.getByTestId('tl-mic').click();
			await expect(notice).toBeVisible({ timeout: 30_000 });
			await expect(bar).toHaveAttribute('data-status', 'connecting');
			// It fades in; the picture shows it whole.
			await expect.poll(() => notice.evaluate((el: Element) => {
				let seen = 1;
				for (let at: Element | null = el; at; at = at.parentElement) seen *= Number(getComputedStyle(at).opacity);
				return seen;
			})).toBe(1);
			await picture(page, testInfo, `voice-notice-${device.name}`);
			expect(await microphoneAsked(), 'no microphone before the answer').toBe(0);
			expect(calls, 'no call connection before the answer').toEqual([]);

			await notice.getByTestId('notification-secondary-action').click();
			await expect(bar, 'cancelled: no call').toHaveCount(0);
			await expect(page.getByTestId('tl-mic')).toBeVisible();
			expect(await microphoneAsked()).toBe(0);
			expect(calls).toEqual([]);
		});
	}

	await test.step('confirmed once: the call starts, and the next one does not ask again', async () => {
		await page.getByTestId('tl-mic').click();
		await notice.getByTestId('notification-action').click();
		await expect(bar).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
		expect(calls).toHaveLength(1);
		await page.getByTestId('tl-call-end').click();
		await expect(bar).toHaveCount(0);
		await page.getByTestId('tl-mic').click();
		await expect(bar).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
		await expect(notice).toHaveCount(0);
		await page.getByTestId('tl-call-end').click();
	});
});
