/**
 * The call on the new timeline, opened by its address: the page may use the microphone and the
 * camera there (hooks.server.ts; hooks.server.test.ts holds the rule for every other address).
 *
 * The file name matters: CI gives the speech worker and the recorded voice only to
 * voice-call*.spec.ts. Pictures are attached for the comparison with
 * docs/design-concepts/timeline-2026-12/screens (tkcall, tcall, cans, cam, L_call).
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
import { installNativeVoiceInput, nativeVoiceInput } from './helpers/voice-call-test-helpers';
import { DEVICES, openTimeline, askCapital, picture, callCore, acknowledgeVoice } from './timeline/helpers/call-conversation';
import type { Locator, Page, Route, TestInfo } from '@playwright/test';

const test = withProofAudio(auditedTest);
// The four tests share one 20 minute CI limit: a blocked tap fails within seconds and with a
// picture, and a failure is reported once instead of being repeated.
test.use({ launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) }, actionTimeout: 15_000 });
test.describe.configure({ retries: 0 });

// Phone and iPad are pressed with a real touch: a tap sends its click only after the finger has
// left, when the call bar already lies where the big button was.
test.use({ hasTouch: true });
const press = (target: Locator, device: { name: string }): Promise<void> => (device.name === 'laptop' ? target.click() : target.tap());

const heightOf = (line: Locator): Promise<number> => line.evaluate((el: HTMLElement) => el.getBoundingClientRect().height);

/** How far the words may run: the free space between their right end and the content edge of the bar. */
const freeRightOfWords = (page: Page): Promise<number> =>
	page.getByTestId('tl-call-bar').evaluate((bar: HTMLElement) => {
		const lines = bar.querySelector('.lines');
		if (!lines) throw new Error('the call bar has no lines');
		return bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight) - lines.getBoundingClientRect().right;
	});

/** The words shown fit into the two lines, and a part that does not begin the message says so. */
const newestWordsAreWhole = (page: Page): Promise<boolean> =>
	page.getByTestId('tl-call-said').evaluate((message: HTMLElement) => {
		const words = message.querySelector('.lines > span');
		return !!words && words.getBoundingClientRect().height <= 48 && /^(… |\P{Ll})/u.test(words.textContent ?? '');
	});

/** A server may still forbid the microphone for this address: the bar says so, leaves by itself, typing still works. */
for (const device of DEVICES) {
	// contract-test: tooling
	test(`a page without the microphone says so (${device.name})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(120_000);
		await page.setViewportSize(device.size);
		await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
		await acknowledgeVoice(page);
		await page.route(/\/dev\/timeline(\?|$)/, async (route: Route) => {
			const response = await route.fetch();
			const headers = { ...response.headers(), 'permissions-policy': 'microphone=(), camera=()' };
			await route.fulfill({ response, headers });
		});
		await openTimeline(page, 'light');

		const bar = page.getByTestId('tl-call-bar');
		await press(page.getByTestId('tl-mic'), device);
		await expect(page.getByTestId('tl-call-line')).toHaveText('The microphone is not allowed on this page yet', { timeout: 30_000 });
		await expect(bar).toHaveAttribute('data-status', 'error');
		await picture(page, testInfo, `call-not-allowed-${device.name}`);

		await expect(bar, 'the bar leaves by itself').toHaveCount(0, { timeout: 15_000 });
		expect(await callCore(page), 'a call without a microphone opens no core session').toEqual([]);
		await page.getByTestId('tl-type').click();
		await expect(page.getByTestId('tl-field')).toBeVisible();
	});
}

/** The tap may come before the app is connected: the call waits for it instead of failing. */
// contract-test: tooling
test('a tap before the app is connected still starts the call', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(150_000);
	await page.setViewportSize(DEVICES[0].size);
	await installNativeVoiceInput(page);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	await acknowledgeVoice(page);
	let connect = () => {};
	const mayConnect = new Promise<void>((resolve) => (connect = resolve));
	await page.routeWebSocket(/\/v1\/ws(\?|$)/, async (socket) => {
		await mayConnect;
		socket.connectToServer();
	});
	await openTimeline(page, 'light');

	const bar = page.getByTestId('tl-call-bar');
	const waiting = async (): Promise<void> => {
		await page.getByTestId('tl-mic').tap();
		await expect(bar, 'the tap shows at once').toHaveAttribute('data-status', 'connecting', { timeout: 1_000 });
		await expect(page.getByTestId('tl-call-line')).toContainText('Connecting', { timeout: 1_000 });
	};
	await waiting();
	await page.getByTestId('tl-call-end').tap();
	await expect(bar, 'hanging up works while it waits').toHaveCount(0);
	await expect(page.getByTestId('tl-mic')).toBeVisible();

	await waiting();
	await picture(page, testInfo, 'call-connecting-phone');
	// playwright-determinism: allow (the call must not change while the connection is held back, so there is nothing to wait for)
	await page.waitForTimeout(1500);
	await expect(bar, 'the call waits for the connection').toHaveAttribute('data-status', 'connecting');
	connect();
	await expect(bar).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
});

const IPAD = { name: 'ipad', size: { width: 820, height: 1180 } } as const;

for (const device of [...DEVICES, IPAD]) {
	for (const theme of ['light', 'dark'] as const) {
		const label = `${device.name}-${theme}`;
		// contract-test: tooling
		test(`a call on the timeline, opened by its address (${label})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
			test.setTimeout(170_000);
			await page.setViewportSize(device.size);
			await installNativeVoiceInput(page);
			await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
			await acknowledgeVoice(page);
			await openTimeline(page, theme);

			const suffix = label;
			const drawer = page.getByTestId('tl-conversation');
			const handle = page.getByTestId('tl-conversation-handle');
			const answers = page.getByTestId('tl-conversation-answer');
			await handle.click();
			await askCapital(page);
			await expect(answers.last()).toContainText('Berlin', { timeout: 60_000 });
			// The dark run calls from the opened conversation and goes on in it; the light run calls
			// from the timeline and gets a conversation of its own.
			const goesOn = theme === 'dark';
			const closeDrawer = async (): Promise<void> => {
				await page.getByTestId('tl-conversation-grab').click();
				await expect(drawer).toHaveCount(0);
			};
			if (!goesOn) await closeDrawer();

			await press(page.getByTestId('tl-mic'), device);
			const bar = page.getByTestId('tl-call-bar');
			const line = page.getByTestId('tl-call-line');
			await expect(bar).toHaveAttribute('data-status', 'live', { timeout: 45_000 });
			if (goesOn) await closeDrawer();
			await expect(line).toContainText('Listening', { timeout: 20_000 });
			await picture(page, testInfo, `call-listening-${suffix}`);
			await expect(bar.getByRole('button').filter({ visible: true }), 'handle, words, camera, hang up: no file button while calls take no files').toHaveCount(4);
			const emptyHeight = await heightOf(line);
			expect(emptyHeight).toBeCloseTo(47, 0);
			await expect(bar, 'no time in the bar').not.toContainText(/\d:\d\d/);
			expect(await freeRightOfWords(page), 'the words use the whole width').toBeCloseTo(0, 0);

			// Camera on and off again: it fills the page above the bar, the call goes on.
			await press(page.getByTestId('tl-call-camera-toggle'), device);
			await expect(page.getByTestId('tl-call-camera')).toBeVisible({ timeout: 15_000 });
			await expect(bar).toHaveAttribute('data-status', 'live');
			await picture(page, testInfo, `call-camera-${suffix}`);
			await press(page.getByTestId('tl-call-camera-toggle'), device);
			await expect(page.getByTestId('tl-call-camera')).toHaveCount(0);
			// The call engine gives up after five seconds without the shared core: outlast that.
			// playwright-determinism: allow (the time itself is tested: longer than the five seconds after which the engine gives up)
			await page.waitForTimeout(6_000);
			await expect(bar).toHaveAttribute('data-status', 'live');
			await expect(line).toContainText('Listening');

			await expect.poll(async () => (await nativeVoiceInput(page)).speechReady).toBe(true);
			await page.evaluate(() =>
				(window as unknown as { __nativeVoiceInput: { play: (short: boolean) => void } }).__nativeVoiceInput.play(false)
			);
			const said = page.getByTestId('tl-call-said');
			await expect(said.filter({ hasText: 'ramen' }).first(), 'what the user says').toHaveAttribute('data-ai', 'false', { timeout: 90_000 });
			expect(await heightOf(line), 'one line or two, the height stays').toBe(emptyHeight);
			await picture(page, testInfo, `call-user-${suffix}`);
			await expect(bar).toHaveAttribute('data-speaker', 'assistant', { timeout: 90_000 });
			await expect(line).not.toContainText('Listening');
			await expect(said, 'one message at a time').toHaveCount(1);
			await expect(said).toHaveAttribute('data-ai', 'true');
			await expect(said).toContainText('noodles', { timeout: 30_000 });
			await expect.poll(() => newestWordsAreWhole(page), { message: 'the newest words are in view' }).toBe(true);
			expect(await heightOf(line), 'the same as before the first word').toBe(emptyHeight);
			await expect(bar, 'no time in the bar').not.toContainText(/\d:\d\d/);
			await picture(page, testInfo, `call-answer-${suffix}`);

			await press(line, device);
			await expect(drawer).toBeVisible();
			await expect(bar).toBeVisible();
			await expect(page.getByTestId('tl-conversation-user').filter({ hasText: 'ramen' })).toHaveCount(1, { timeout: 30_000 });
			await expect(page.getByTestId('tl-conversation-user').filter({ hasText: 'capital of Germany' })).toHaveCount(goesOn ? 1 : 0);
			await expect(answers).toHaveCount(goesOn ? 2 : 1, { timeout: 60_000 });
			await picture(page, testInfo, `conversation-in-call-${suffix}`);
			// The open conversation dims the page, never the call: hanging up stays one tap away.
			expect
				.soft(
					await page.getByTestId('tl-call-end').evaluate((button: HTMLElement) => {
						const box = button.getBoundingClientRect();
						const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
						return !!top && button.contains(top);
					}),
					'the hang-up button lies above the open conversation'
				)
				.toBe(true);
			await page.getByTestId('tl-conversation-grab').click();

			// Nothing extra after the call.
			await press(page.getByTestId('tl-call-end'), device);
			await expect(bar).toHaveCount(0);
			await expect(page.getByTestId('tl-mic')).toBeVisible();
			await expect(drawer).toHaveCount(0);
			// The timeline has no session of the app's own, so the call opened one; it is gone now.
			expect(await callCore(page)).toEqual(['opened', 'closed']);

			// The conversation says so at once; then it is kept across a reload.
			const pastCall = page.getByTestId('tl-conversation-divider').filter({ hasText: /^Call at .+, 1 minute$/ });
			await handle.click();
			await expect(pastCall).toHaveCount(1, { timeout: 15_000 });
			await page.getByTestId('tl-conversation-grab').click();
			await expect(drawer).toHaveCount(0);
			await openTimeline(page, theme);
			await handle.click();
			await expect(answers).toHaveCount(goesOn ? 2 : 1, { timeout: 45_000 });
			await expect(pastCall).toHaveCount(1);
			await picture(page, testInfo, `conversation-after-reload-${suffix}`);
		});
	}
}
