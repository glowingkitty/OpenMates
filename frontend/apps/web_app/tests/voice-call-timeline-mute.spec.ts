/**
 * Muting a call on the timeline: the big round microphone in the centre of the row. One tap mutes,
 * the next unmutes; while muted no audio leaves the page (counted on the call's own socket) and
 * nothing said is heard; muting during an answer leaves the answer alone; mute survives the
 * conversation being pulled up and the camera; a new call starts unmuted. Pictures of every state.
 *
 * The file name matters: CI gives the recorded voice only to voice-call*.spec.ts.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
import type { Locator, Page, TestInfo } from '@playwright/test';
import { installNativeVoiceInput, nativeVoiceInput } from './helpers/voice-call-test-helpers';
import { DEVICES, acknowledgeVoice, openTimeline, picture, switchCamera } from './timeline/helpers/call-conversation';

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) }, actionTimeout: 15_000, hasTouch: true });
test.describe.configure({ retries: 0 });

const press = (target: Locator, device: { name: string }): Promise<void> => (device.name === 'laptop' ? target.click() : target.tap());

/** Counts the microphone frames the page sends on the call's socket (a call with on-device transcription sends none; the words heard are then the proof). */
function audioSent(page: Page): { frames: number } {
	const count = { frames: 0 };
	page.on('websocket', (socket) => {
		if (!new URL(socket.url()).pathname.endsWith('/v1/voice-call')) return;
		socket.on('framesent', ({ payload }) => {
			if (typeof payload === 'string' && JSON.parse(payload).type === 'mic_audio') count.frames++;
		});
	});
	return count;
}

const speak = (page: Page): Promise<void> =>
	page.evaluate(() => (window as unknown as { __nativeVoiceInput: { play: (short: boolean) => void } }).__nativeVoiceInput.play(false));

for (const device of DEVICES) {
	for (const theme of ['light', 'dark'] as const) {
		const label = `${device.name}-${theme}`;
		// contract-test: direct surface=gui.web assertions=video-call.timeline.call-bar-row
		test(`the microphone button of a call (${label})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
			test.setTimeout(170_000);
			await page.setViewportSize(device.size);
			const sent = audioSent(page);
			await installNativeVoiceInput(page);
			await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
			await acknowledgeVoice(page);
			await openTimeline(page, theme);

			const bar = page.getByTestId('tl-call-bar');
			const mute = page.getByTestId('tl-call-mute');
			const note = page.getByTestId('tl-call-muted-note');
			await press(page.getByTestId('tl-mic'), device);
			await expect(bar).toHaveAttribute('data-status', 'live', { timeout: 45_000 });

			// The tap that started the call neither mutes nor hangs up.
			await expect(mute).toHaveAttribute('aria-pressed', 'false');
			await expect(mute).toHaveAccessibleName('Mute');
			await expect(bar).toHaveAttribute('data-muted', 'false');
			const order = await Promise.all(
				['tl-call-plus', 'tl-call-mute', 'tl-call-end'].map(async (id) => Math.round((await bar.getByTestId(id).boundingBox())!.x))
			);
			expect(order, 'plus, microphone, hang up from left to right').toEqual([...order].sort((a, b) => a - b));
			const box = (await mute.boundingBox())!;
			expect(box.width, 'the microphone is the big round button').toBeCloseTo(88, 0);
			await picture(page, testInfo, `mute-on-${label}`);

			// Muted: the state shown is the engine's, the words say nothing is sent, no audio goes out.
			await press(mute, device);
			await expect(mute).toHaveAttribute('aria-pressed', 'true');
			await expect(mute).toHaveAccessibleName('Unmute');
			await expect(note).toContainText('Your microphone is off');
			await expect(note).toContainText('Nothing you say is sent.');
			await expect(page.getByTestId('tl-call-glow')).toHaveCount(0);
			await picture(page, testInfo, `mute-muted-${label}`);
			await expect.poll(async () => (await nativeVoiceInput(page)).speechReady).toBe(true);
			const before = sent.frames;
			await speak(page);
			// playwright-determinism: allow (something that must NOT happen: the recorded voice plays for a while and nothing may go out)
			await page.waitForTimeout(6_000);
			expect(sent.frames, 'no audio leaves the page while muted').toBe(before);
			await expect(page.getByTestId('tl-call-said')).toHaveCount(0);

			// Still muted when the conversation is pulled up and the camera changes.
			await press(page.getByTestId('tl-call-line'), device);
			await expect(page.getByTestId('tl-conversation')).toBeVisible();
			await expect(mute).toHaveAttribute('aria-pressed', 'true');
			await page.getByTestId('tl-conversation-grab').click();
			await switchCamera(page, (target) => press(target, device));
			await expect(page.getByTestId('tl-call-camera')).toBeVisible({ timeout: 15_000 });
			await expect(mute).toHaveAttribute('aria-pressed', 'true');
			await switchCamera(page, (target) => press(target, device));
			await expect(page.getByTestId('tl-call-camera')).toHaveCount(0);

			// Unmuted: what is said is heard again.
			await press(mute, device);
			await expect(mute).toHaveAttribute('aria-pressed', 'false');
			await expect(note).toHaveCount(0);
			await speak(page);
			await expect(page.getByTestId('tl-call-said').first()).toBeVisible({ timeout: 90_000 });

			// Muted while OpenMates answers: the answer is not cut and keeps its words.
			await expect(bar).toHaveAttribute('data-speaker', 'assistant', { timeout: 90_000 });
			await press(mute, device);
			await expect(mute).toHaveAttribute('aria-pressed', 'true');
			// Either OpenMates is still speaking (its words stay) or the answer is over (the bar says the microphone is off);
			// the answer itself is whole on the page either way.
			await expect(page.getByText('cook the noodles').first()).toBeVisible({ timeout: 30_000 });
			await expect(page.getByTestId('tl-call-said').or(note).first()).toBeVisible();
			await picture(page, testInfo, `mute-answer-${label}`);

			// A new call starts unmuted.
			await press(page.getByTestId('tl-call-end'), device);
			await expect(bar).toHaveCount(0);
			await press(page.getByTestId('tl-mic'), device);
			await expect(bar).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
			await expect(mute).toHaveAttribute('aria-pressed', 'false');
			await press(page.getByTestId('tl-call-end'), device);
			await expect(bar).toHaveCount(0);
		});
	}
}
