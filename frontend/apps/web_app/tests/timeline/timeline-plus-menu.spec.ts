/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=pictures and files only, no sound is played or recorded
/**
 * The choices behind the plus button: Photo opens the picker for pictures, File the one for
 * files that are not media, Camera the camera (the device's own on a touch screen, the page's
 * with its shutter on a laptop). What cannot be added is named. Real account; the camera is
 * Chromium's test picture. The iPhone app's own camera is not reachable from here.
 */
import type { FileChooser, Page, TestInfo } from '@playwright/test';
import { openTimeline, picture } from './helpers/call-conversation';

const { devices } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('../helpers/cookie-audit');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');

const PICTURE = path.resolve(__dirname, '../fixtures/golden_gate_bridge.jpg');
const TOO_LARGE_BYTES = 101 * 1024 * 1024;

test.use({
	launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
	permissions: ['camera']
});

async function chooserOf(page: Page, choice: string): Promise<{ chooser: FileChooser; accept: string; capture: string | null }> {
	const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 15_000 }), page.getByTestId(choice).click()]);
	const field = chooser.element();
	return {
		chooser,
		accept: (await field.getAttribute('accept')) ?? '',
		capture: await field.getAttribute('capture')
	};
}

// contract-test: tooling
test('plus menu on a laptop: each choice opens its own picker, limits are said', async ({ page }: { page: Page }, testInfo: TestInfo) => {
	test.setTimeout(240_000);
	await page.setViewportSize({ width: 1280, height: 800 });
	await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
	await openTimeline(page, 'light');
	const pictures = page.locator('[data-testid="tl-field"] img');

	await test.step('Photo takes pictures only, several at once', async () => {
		await page.getByTestId('tl-plus').click();
		await expect(page.getByTestId('tl-plus-menu')).toBeVisible();
		await picture(page, testInfo, 'plus-laptop');
		const { chooser, accept, capture } = await chooserOf(page, 'tl-plus-photo');
		expect(accept).toBe('image/*');
		expect(capture).toBeNull();
		expect(chooser.isMultiple()).toBe(true);
		await chooser.setFiles(PICTURE);
		await expect(pictures).toHaveCount(1);
	});

	await test.step('File leaves pictures and videos out and names what does not fit', async () => {
		await page.getByTestId('tl-field-plus').click();
		const { chooser, accept } = await chooserOf(page, 'tl-plus-file');
		expect(accept).toContain('.pdf');
		expect(accept).not.toMatch(/image|video|audio/);
		const large = testInfo.outputPath('long-list.txt');
		fs.writeFileSync(large, '');
		fs.truncateSync(large, TOO_LARGE_BYTES);
		await chooser.setFiles(large);
		await expect(page.getByText('long-list.txt was not added: a message holds up to 100 MB')).toBeVisible();
		await picture(page, testInfo, 'plus-too-large');
	});

	await test.step('Camera shows its picture and the shutter adds the photo', async () => {
		if (!(await page.getByTestId('tl-plus-camera').isVisible())) await page.getByTestId('tl-field-plus').click();
		await page.getByTestId('tl-plus-camera').click();
		await expect(page.getByTestId('tl-photo')).toBeVisible();
		await expect(page.getByTestId('tl-photo-snap')).toBeEnabled({ timeout: 30_000 });
		const box = await page.getByTestId('tl-photo').boundingBox();
		expect(box, 'the camera fills the page').toMatchObject({ x: 0, y: 0, width: 1280, height: 800 });
		await picture(page, testInfo, 'plus-camera-laptop');
		await page.getByTestId('tl-photo-snap').click();
		await expect(page.getByTestId('tl-photo')).toHaveCount(0);
		await expect(pictures).toHaveCount(2);
		await picture(page, testInfo, 'plus-photo-taken');
	});
});

test.describe('touch screen', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, userAgent: devices['Pixel 7'].userAgent });

	// contract-test: tooling
	test('plus menu on a phone: Camera opens the device camera, a video is refused by name', async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(240_000);
		await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
		await openTimeline(page, 'light');
		await page.getByTestId('tl-plus').tap();
		await picture(page, testInfo, 'plus-phone');
		const camera = await chooserOf(page, 'tl-plus-camera');
		expect(camera.accept).toBe('image/*');
		expect(camera.capture, 'the camera, not the picture library').toBe('environment');
		await expect(page.getByTestId('tl-photo')).toHaveCount(0);

		const photo = await chooserOf(page, 'tl-plus-photo');
		await photo.chooser.setFiles({ name: 'holiday.mp4', mimeType: 'video/mp4', buffer: Buffer.from('video') });
		await expect(page.getByText('holiday.mp4 was not added: videos cannot be sent')).toBeVisible();
		await expect(page.getByTestId('tl-field'), 'nothing was added').toHaveCount(0);
		await picture(page, testInfo, 'plus-video-refused');
	});
});
