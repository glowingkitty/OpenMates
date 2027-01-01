/**
 * Speaking with the camera on, on the timeline: the camera fills the page and shows a picture,
 * its pictures go out with the call, a spoken question is answered, and the camera goes off again. A page that
 * crashes fails the test. voice-call-timeline.spec.ts only switches the camera on and off.
 *
 * The file name matters: CI gives the recorded voice only to voice-call*.spec.ts.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
import type { Page, TestInfo } from '@playwright/test';
import { installNativeVoiceInput, nativeVoiceInput } from './helpers/voice-call-test-helpers';
import { acknowledgeVoice, openTimeline, picture, switchCamera } from './timeline/helpers/call-conversation';

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) }, actionTimeout: 15_000 });
test.describe.configure({ retries: 0 });

/** Counts the camera pictures the page sends with the call. */
function cameraPictures(page: Page): { sent: number } {
	const count = { sent: 0 };
	page.on('websocket', (socket) => {
		if (!new URL(socket.url()).pathname.endsWith('/v1/voice-call')) return;
		socket.on('framesent', ({ payload }) => {
			if (typeof payload === 'string' && JSON.parse(payload).type === 'camera_frame') count.sent++;
		});
	});
	return count;
}

/** What the preview shows: 'nothing' until a playing picture has arrived that is not black. */
function previewShows(page: Page): Promise<string> {
	return page.getByTestId('tl-call-camera').locator('video').evaluate((video: HTMLVideoElement) => {
		if (video.paused || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || video.videoWidth === 0) return 'nothing';
		const canvas = document.createElement('canvas');
		canvas.width = 32;
		canvas.height = 32;
		const context = canvas.getContext('2d')!;
		context.drawImage(video, 0, 0, 32, 32);
		const { data } = context.getImageData(0, 0, 32, 32);
		return data.some((value, i) => i % 4 !== 3 && value > 40) ? 'a picture' : 'nothing';
	});
}

for (const { name, size } of [
	{ name: 'phone', size: { width: 390, height: 844 } },
	{ name: 'ipad', size: { width: 820, height: 1180 } }
]) {
	// contract-test: tooling
	test(`a question with the camera on is answered (${name})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(240_000);
		let crashed = false;
		page.on('crash', () => (crashed = true));
		const pictures = cameraPictures(page);
		await page.setViewportSize(size);
		await installNativeVoiceInput(page);
		await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
		await acknowledgeVoice(page);
		await openTimeline(page, 'light');

		const bar = page.getByTestId('tl-call-bar');
		const camera = page.getByTestId('tl-call-camera');
		await page.getByTestId('tl-mic').click();
		await expect(bar).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
		await switchCamera(page, (target) => target.click());
		await expect(camera).toBeVisible();
		const switchedOn = Date.now();
		await expect.poll(() => previewShows(page), { message: 'the preview shows the camera', timeout: 15_000 }).toBe('a picture');
		await picture(page, testInfo, `call-camera-on-${name}`);
		await expect.poll(() => pictures.sent, { message: 'camera pictures go out', timeout: 20_000 }).toBeGreaterThan(2);

		// Left on: a page that cannot keep the camera open fails within its first seconds.
		const before = pictures.sent;
		// playwright-determinism: allow (the time itself is tested: ten seconds with the camera on, with nothing to wait for)
		await page.waitForTimeout(10_000);
		expect(crashed, 'the page survives ten seconds with the camera on').toBe(false);
		expect(await previewShows(page), 'the preview still shows the camera').toBe('a picture');
		expect(pictures.sent - before, 'pictures keep going out').toBeGreaterThan(4);

		await expect.poll(async () => (await nativeVoiceInput(page)).speechReady).toBe(true);
		await page.evaluate(() =>
			(window as unknown as { __nativeVoiceInput: { play: (short: boolean) => void } }).__nativeVoiceInput.play(false)
		);
		await expect(bar).toHaveAttribute('data-speaker', 'assistant', { timeout: 90_000 });
		// The test backend answers the plain question with a recipe. Sent with a camera picture the
		// question is no longer plain, and it repeats it. While the line changes, the message that
		// leaves is still there: the last one is the new one.
		await expect(page.getByTestId('tl-call-said').last()).toContainText('I received your text: How do I make ramen?', { timeout: 30_000 });
		await expect(camera, 'the camera stays on while OpenMates answers').toBeVisible();
		expect(await previewShows(page), 'the preview shows the camera during the answer').toBe('a picture');
		await picture(page, testInfo, `call-camera-answer-${name}`);

		const seconds = Math.round((Date.now() - switchedOn) / 1000);
		const total = `camera on ${seconds} s, pictures sent ${pictures.sent}`;
		console.log(`[camera] ${name}: ${total}`);
		await testInfo.attach(`camera-count-${name}`, { body: total, contentType: 'text/plain' });
		await switchCamera(page, (target) => target.click());
		await expect(camera).toHaveCount(0);
		await expect(bar).toHaveAttribute('data-status', 'live');
		await page.getByTestId('tl-call-end').click();
		await expect(bar).toHaveCount(0);
		expect(crashed).toBe(false);
	});
}
