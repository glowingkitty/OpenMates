import { expect, test } from '../helpers/cookie-audit';

// playwright-account: not_required reason=isolated_component_preview
// proof-audio: not_required reason=static settings proposal without audio
// CI warm-up visits the first preview route named here; it must be a component page.
const WARMUP_ROUTE = '/dev/preview/ui-proposals/on-device-speech-settings/After';
// UI proposal for TASK-753 (owner decision 19 Dec): reviewed by Marco on
// /dev/preview/compare/on-device-speech-settings before it is built.
test.use({ trace: 'retain-on-failure' });

const url = (variant: string, theme = 'light') =>
	`${WARMUP_ROUTE}?variant=${variant}&theme=${theme}&width=440&chrome=0`;

const variants: Array<[string, RegExp | null]> = [
	['current', null],
	['ready', /on this iPhone/],
	['cloud', /sent to our speech provider/],
	['downloading', /Until the download finishes/],
	['waitingForWifi', /downloads on Wi-Fi/],
	['unsupported', /doesn't support your language/],
];

// contract-test: tooling
test('every state of the speech settings proposal renders with its note', async ({ page }, testInfo) => {
	test.setTimeout(180_000);
	await page.setViewportSize({ width: 480, height: 640 });
	for (const [variant, note] of variants) {
		for (const theme of ['light', 'dark']) {
			await page.goto(url(variant, theme));
			await expect(page.getByTestId('component-preview-canvas')).toHaveAttribute('data-preview-ready', 'true', { timeout: 30_000 });
			const canvas = page.getByTestId('component-preview-canvas');
			if (note) {
				await expect(canvas.getByText('Cloud transcription', { exact: true })).toBeVisible();
				await expect(canvas.getByText('More accurate · 15 credits/min')).toBeVisible();
				await expect(canvas.getByText(note)).toBeVisible();
			} else {
				await expect(canvas.getByText('Cloud transcription', { exact: true })).toHaveCount(0);
			}
			if (variant === 'waitingForWifi') await expect(canvas.getByRole('button', { name: 'Download over mobile data' })).toBeVisible();
			await testInfo.attach(`${variant}-${theme}`, { body: await canvas.screenshot(), contentType: 'image/png' });
		}
	}
});
