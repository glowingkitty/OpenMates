/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=no_sound_in_this_flow
/**
 * The public pages of an example and of an announcement lead a visitor into the app, to that chat. It
 * comes with the app, so it is there without an account and without asking the server for its messages.
 */
export {};
import type { Page, TestInfo } from '@playwright/test';

const { test, expect } = require('../helpers/cookie-audit');
const { playServer } = require('./helpers/visitor');

const SIZES = [
	{ name: 'iphone', width: 390, height: 844 },
	{ name: 'laptop', width: 1440, height: 900 }
];
const PLACES = [
	{ name: 'example', address: '/example/berlin-mitte-work-friendly-restaurants' },
	{ name: 'announcement', address: '/#chat-id=announcements-introducing-openmates-v011' }
];

for (const { name, ...size } of SIZES) {
	// contract-test: tooling
	test(`timeline: a public chat opens for a visitor (${name})`, async ({ page }: { page: Page }, testInfo: TestInfo) => {
		test.setTimeout(6 * 60_000);
		const asked: string[] = [];
		page.on('request', (request) => {
			if (/\/v1\/chats\/[^/]+\/messages\/window/.test(request.url())) asked.push(new URL(request.url()).pathname);
		});
		// A test server counts as self-hosted, where only the login is open to guests.
		await playServer(page, { free: true, asked: [] });
		await page.setViewportSize(size);
		for (const place of PLACES) {
			await test.step(place.name, async () => {
				await page.goto('about:blank');
				await page.goto(place.address);
				await expect(page.getByTestId('tl-msg-assistant').first(), 'the answer is shown').toBeVisible({ timeout: 90_000 });
				await expect(page.getByTestId('tl-msg-assistant').first()).toContainText(/\w{3,}/);
				await expect(page.getByTestId('tl-chat-error'), 'nothing failed').toHaveCount(0);
				await testInfo.attach(`${place.name}-${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
			});
		}
		await test.step('the result of an example opens large', async () => {
			await page.goto('about:blank');
			await page.goto('/example/damped-sine-decay-plot');
			const picture = page.getByTestId('tl-chat-picture');
			await expect(picture).toBeVisible({ timeout: 90_000 });
			await picture.click();
			const full = page.getByTestId('tl-embed-full');
			// playwright-determinism: allow, the drawing library names its own parts and offers no test id
			await expect(full.locator('.function-plot .graph path').first(), 'the curve is drawn').toBeAttached({ timeout: 60_000 });
			await testInfo.attach(`example-result-${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
		});
		expect(asked, 'the server is not asked for a chat that comes with the app').toEqual([]);
	});
}
