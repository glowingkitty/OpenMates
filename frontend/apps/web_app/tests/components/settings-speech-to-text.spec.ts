import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// proof-audio: not_required reason=settings section without audio playback or capture
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/settings/privacy/SettingsSpeechToText';
// Privacy "Speech to text" section of the Apple app (TASK-753), approved by Marco on
// /dev/preview/compare/on-device-speech-settings. Fixture status source, no native bridge.
test.use({ trace: 'retain-on-failure' });

const url = (variant: string | null, theme = 'light') =>
	`${WARMUP_ROUTE}?${variant ? `variant=${variant}&` : ''}theme=${theme}&width=440&chrome=0`;

const states: Array<[string | null, string, RegExp]> = [
	[null, 'speech-note-device', /on this device\. Nothing is sent and it costs no credits/],
	['downloading', 'speech-note-downloading', /Until the download finishes/],
	['waitingForWifi', 'speech-note-wifi', /\(337 MB\) downloads on Wi-Fi/],
	['unsupported', 'speech-note-unsupported', /doesn't support your language/],
	['unavailable', 'speech-note-unavailable', /isn't available right now/],
];

async function open(page: import('@playwright/test').Page, variant: string | null, theme = 'light') {
	await page.goto(url(variant, theme));
	const canvas = page.getByTestId('component-preview-canvas');
	await expect(canvas).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
	return canvas;
}

// contract-test: supporting surface=gui.web assertions=apple-on-device-speech.cloud-opt-in-shows-cost,apple-on-device-speech.cloud-fallback
test('every model state shows its note under the cloud switch with its cost', async ({ page }, testInfo) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 480, height: 520 });
	for (const [variant, testId, note] of states) {
		for (const theme of ['light', 'dark']) {
			const canvas = await open(page, variant, theme);
			await expect(canvas.getByText('Speech to text', { exact: true })).toBeVisible();
			await expect(canvas.getByText('Cloud transcription', { exact: true })).toBeVisible();
			await expect(canvas.getByText('More accurate · 15 credits/min')).toBeVisible();
			await expect(canvas.getByTestId(testId)).toHaveText(note);
			await testInfo.attach(`${variant ?? 'ready'}-${theme}`, { body: await canvas.screenshot(), contentType: 'image/png' });
		}
	}
});

// contract-test: supporting surface=gui.web assertions=apple-on-device-speech.cloud-opt-in-shows-cost
test('the cloud switch is off by default, turns on with its cost note and is stored per device', async ({ page }, testInfo) => {
	const canvas = await open(page, null);
	await expect(canvas.getByTestId('speech-note-device')).toBeVisible();
	expect(await page.evaluate(() => localStorage.getItem('openmates.cloudTranscription'))).toBeNull();
	await canvas.getByText('Cloud transcription', { exact: true }).click();
	await expect(canvas.getByTestId('speech-note-cloud')).toHaveText(/Uses 15 credits per minute/);
	await expect.poll(() => page.evaluate(() => localStorage.getItem('openmates.cloudTranscription'))).toBe('on');
	await testInfo.attach('cloud-on', { body: await canvas.screenshot(), contentType: 'image/png' });
	await canvas.getByText('Cloud transcription', { exact: true }).click();
	await expect(canvas.getByTestId('speech-note-device')).toBeVisible();
	await expect.poll(() => page.evaluate(() => localStorage.getItem('openmates.cloudTranscription'))).toBeNull();
});

// contract-test: supporting surface=gui.web assertions=apple-on-device-speech.model-download
test('waiting for Wi-Fi offers the mobile data download, which starts the download', async ({ page }, testInfo) => {
	const canvas = await open(page, 'waitingForWifi');
	await canvas.getByRole('button', { name: 'Download over mobile data' }).click();
	await expect(canvas.getByTestId('speech-note-downloading')).toBeVisible();
	await expect(canvas.getByText('Downloading the speech model (337 MB)')).toBeVisible();
	await testInfo.attach('mobile-data-allowed', { body: await canvas.screenshot(), contentType: 'image/png' });
});
