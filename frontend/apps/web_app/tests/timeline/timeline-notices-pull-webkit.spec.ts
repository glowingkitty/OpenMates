/* eslint-disable @typescript-eslint/no-require-imports -- Playwright specs share CommonJS helpers. */
// proof-audio: not_required reason=pulls a notice away, no sound is played or recorded
/**
 * A notice is pulled away upwards in WebKit, the engine of Safari and of the iPhone app. The pull
 * is the browser's own pointer input (Playwright has no moving finger in WebKit), so capture,
 * springing back and the suppressed tap are the engine's. That a finger's pull is not taken over
 * by scrolling is checked as the style the engine has resolved. A moving finger itself is proven
 * in Chromium (components/timeline-notifications); a real iPhone is not part of this proof.
 */
import type { Locator, Page, TestInfo } from '@playwright/test';
import { openTimeline } from './helpers/call-conversation';
import { TOUCH_DEVICES } from './helpers/pull-steps';

const { test, expect } = require('../helpers/cookie-audit');
const { installE2EServerContentOverrideGate } = require('../signup-flow-helpers');
const { loginToTestAccount } = require('../helpers/chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('../helpers/webkit-local-cookies');

const STEPS = 8;

test.use({ browserName: 'webkit', launchOptions: { args: [] } });

async function notify(page: Page, title: string): Promise<void> {
	await page.waitForFunction(() => sessionStorage.getItem('openmates_e2e_notification_stack_ready') === 'true');
	await page.evaluate((name) => {
		const notice = { type: 'error', title: name, message: 'Your message is still here.', actionLabel: 'Try again', actionEventName: 'tl-test-again' };
		window.dispatchEvent(new CustomEvent('openmates:e2e:add-notifications', { detail: { notifications: [notice] } }));
	}, title);
}

/** Takes the words of the notice and moves by `dy`; `held` runs while it is still held. */
async function pull(page: Page, notice: Locator, words: string, dy: number, held: () => Promise<void>): Promise<void> {
	const box = await notice.getByText(words).boundingBox();
	if (!box) throw new Error('The notice is not on the screen');
	const x = box.x + box.width / 2;
	const y = box.y + box.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	for (let i = 1; i <= STEPS; i++) await page.mouse.move(x, y + (dy * i) / STEPS);
	await held();
	await page.mouse.up();
}

for (const device of TOUCH_DEVICES) {
	test.describe(device.name, () => {
		test.use({ viewport: device.size, hasTouch: true });
		// contract-test: tooling
		test(`a notice is pulled away in WebKit (${device.name})`, async (
			{ page, browserName }: { page: Page; browserName: string },
			testInfo: TestInfo
		) => {
			test.setTimeout(180_000);
			expect(browserName).toBe('webkit');
			await keepAuthCookiesOnPlainHttpWebKit(page.context(), browserName);
			await installE2EServerContentOverrideGate(page, 'timeline-notices-pull');
			await loginToTestAccount(page, () => {}, async () => {}, { waitForEditor: false });
			await openTimeline(page, 'light');
			await notify(page, 'Not sent');

			const front = page.locator('[data-testid="notification-stack-item"][data-stack-depth="0"]:not(.gone)');
			await expect(front).toContainText('Not sent');
			const top = (): Promise<number> => front.evaluate((el: Element) => Math.round(el.getBoundingClientRect().top));
			/** It has glided in: the same place twice in a row. */
			const settledTop = async (): Promise<number> => {
				let last = Number.NaN;
				await expect.poll(async () => { const now = await top(); const same = now === last; last = now; return same; }, { intervals: [250] }).toBe(true);
				return last;
			};
			const rest = await settledTop();
			const drag = page.locator('.nst .ndk').filter({ has: page.getByText('Not sent') }).first(); // playwright-determinism: allow (the style sits on the layer that is pulled, which has no name of its own)
			expect(await drag.evaluate((el: Element) => getComputedStyle(el).touchAction), 'no scrolling takes the finger away').toBe('none');

			await test.step('a short pull springs back', async () => {
				await pull(page, front, 'Not sent', -20, async () => {
					await expect.poll(top).toBe(rest - 20);
					// Slower than a flick.
					// playwright-determinism: allow (the speed of the pull is what is tested)
					await page.waitForTimeout(400);
					await testInfo.attach(`held-${device.name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
				});
				await expect.poll(top, { message: 'back in its place' }).toBe(rest);
				await expect(front).toContainText('Not sent');
			});

			await test.step('pulled down it gives only a little', async () => {
				await pull(page, front, 'Not sent', 100, async () => expect.poll(top).toBe(rest + 18));
				await expect.poll(top).toBe(rest);
			});

			await test.step('a long pull takes it away, and the page below stays usable', async () => {
				await pull(page, front, 'Not sent', -60, async () => {});
				await expect(page.getByText('Your message is still here.')).toHaveCount(0);
				await page.getByTestId('tl-type').click();
				await expect(page.getByTestId('tl-field')).toBeVisible();
				await testInfo.attach(`gone-${device.name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
			});
		});
	});
}
