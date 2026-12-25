/**
 * Pressing the big button on the timeline starts a call and never opens the text field: right
 * after the page appears on a slow network, while the page is busy, and when the call cannot
 * start. Pressed with a real touch, on the timeline and in an open chat.
 *
 * The file name matters: CI gives the speech worker and the recorded voice only to voice-call*.spec.ts.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- Existing shared helpers use CommonJS. */
const { expect, test: auditedTest } = require('./helpers/cookie-audit');
const { withProofAudio, proofAudioLaunchArgs } = require('./helpers/proof-audio');
const { loginToTestAccount } = require('./helpers/chat-test-helpers');
import type { CDPSession, Page, TestInfo } from '@playwright/test';
import { installNativeVoiceInput } from './helpers/voice-call-test-helpers';
import { DEVICES, acknowledgeVoice, openTimeline, picture } from './timeline/helpers/call-conversation';
import { seedShortTalk } from './timeline/helpers/seed-short-talk';

const test = withProofAudio(auditedTest);
test.use({ launchOptions: { args: proofAudioLaunchArgs({ voiceWav: null }) }, actionTimeout: 15_000, hasTouch: true });
test.describe.configure({ retries: 0 });

/** A firm press; holding begins at 500 ms. */
const PRESS_MS = 400;
const HOLD_MS = 900;
/** Longer than the hold time: the page answers no touch meanwhile. */
const BUSY_MS = 900;

/** Remembers whether the text field was ever there, however short. */
async function watchField(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const seen = window as unknown as { __fieldSeen: boolean };
		seen.__fieldSeen = false;
		new MutationObserver(() => {
			if (document.querySelector('[data-testid="tl-field"]')) seen.__fieldSeen = true;
		}).observe(document, { childList: true, subtree: true });
	});
}
const fieldSeen = (page: Page): Promise<boolean> =>
	page.evaluate(() => (window as unknown as { __fieldSeen: boolean }).__fieldSeen);

/** A finger on the big button; `busy` keeps the page from answering until after it has left. */
async function pressBigButton(page: Page, cdp: CDPSession, busy = false, ms = PRESS_MS): Promise<void> {
	const box = await page.getByTestId('tl-mic').boundingBox();
	expect(box).not.toBeNull();
	const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
	const blocked = busy
		? page.evaluate((ms: number) => {
				const end = performance.now() + ms;
				while (performance.now() < end);
			}, BUSY_MS)
		: undefined;
	// playwright-determinism: allow (the length of the press is what is tested)
	await page.waitForTimeout(ms);
	await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await blocked;
}

// contract-test: tooling
test('the big button calls and never opens the text field', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(420_000);
	await page.setViewportSize(DEVICES[0].size);
	await installNativeVoiceInput(page);
	await watchField(page);
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	await acknowledgeVoice(page);
	const talk = await seedShortTalk(page);
	await openTimeline(page, 'light');
	const cdp = await page.context().newCDPSession(page);
	const network = (latency: number, bytesPerSecond: number): Promise<unknown> =>
		cdp.send('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: bytesPerSecond, uploadThroughput: bytesPerSecond });
	let callFails = false;
	await page.routeWebSocket(/\/v1\/voice-call(\?|$)/, (socket) => {
		if (callFails) void socket.close({ code: 1011 });
		else socket.connectToServer();
	});

	const bar = page.getByTestId('tl-call-bar');
	const mic = page.getByTestId('tl-mic');
	const places = [
		{ name: 'timeline', address: '/dev/timeline?day=day&theme=light' },
		{ name: 'chat', address: `/dev/timeline?card=${talk.chatId}&mode=chat&day=day&theme=light` }
	];
	for (const place of places) {
		const open = async (): Promise<void> => {
			await page.goto(place.address, { waitUntil: 'domcontentloaded' });
			await expect(mic).toBeVisible({ timeout: 90_000 });
		};
		const calls = async (what: string): Promise<void> => {
			await expect(bar, `${what}: the press shows at once`).toBeVisible({ timeout: 3_000 });
			await expect(bar, `${what}: the call runs`).toHaveAttribute('data-status', 'live', { timeout: 60_000 });
			expect(await fieldSeen(page), `${what}: no text field`).toBe(false);
		};
		const hangUp = async (): Promise<void> => {
			await page.getByTestId('tl-call-end').tap();
			await expect(bar).toHaveCount(0);
			await expect(mic).toBeVisible();
		};

		await test.step(`${place.name}: right after the page appears on a slow network`, async () => {
			await network(400, 750_000);
			await open();
			await pressBigButton(page, cdp);
			await calls('slow network');
			await picture(page, testInfo, `press-${place.name}-slow`);
			await network(0, -1);
			await hangUp();
		});

		await test.step(`${place.name}: while the page is busy`, async () => {
			await pressBigButton(page, cdp, true);
			await calls('busy page');
			await hangUp();
		});

		await test.step(`${place.name}: the call cannot start`, async () => {
			callFails = true;
			await open();
			await pressBigButton(page, cdp);
			await expect(bar).toHaveAttribute('data-status', 'error', { timeout: 60_000 });
			await expect(page.getByTestId('tl-call-line'), 'the bar says why').toHaveText(/\S+ \S+/);
			await picture(page, testInfo, `press-${place.name}-failed`);
			await expect(bar, 'the bar leaves by itself').toHaveCount(0, { timeout: 15_000 });
			await expect(mic).toBeVisible();
			expect(await fieldSeen(page), 'no text field in place of the call').toBe(false);
			callFails = false;
		});
	}

	await test.step('holding still dictates, and shows it at once', async () => {
		// The test stack has no transcription provider: the connection opens and stays silent.
		await page.routeWebSocket(/\/audio\/realtime-transcription(\?|$)/, () => {});
		const pressed = pressBigButton(page, cdp, false, HOLD_MS);
		await expect(page.getByTestId('tl-field')).toBeVisible({ timeout: 3_000 });
		await expect(page.getByTestId('tl-dictate')).toHaveAttribute('aria-pressed', 'true', { timeout: 1_000 });
		await picture(page, testInfo, 'press-held-dictates');
		await pressed;
		// playwright-determinism: allow (a click that follows the lifted finger must do nothing, so there is nothing to wait for)
		await page.waitForTimeout(500);
		await expect(page.getByTestId('tl-field')).toBeVisible();
		await expect(page.getByTestId('tl-model-menu'), 'lifting the finger presses nothing in the field').toHaveCount(0);
		await expect(bar, 'holding starts no call').toHaveCount(0);
		await picture(page, testInfo, 'press-held-lifted');
	});
});
