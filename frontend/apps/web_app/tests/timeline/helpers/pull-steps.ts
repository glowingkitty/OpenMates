/**
 * The pull of the conversation as a user does it, the same steps in both engines:
 * timeline-conversation-touch.spec.ts (Chromium) and timeline-conversation-touch-webkit.spec.ts.
 */
import type { Page, TestInfo } from '@playwright/test';
import { picture } from './call-conversation';
import type { Pull } from './pull';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- The shared helper is CommonJS.
const { expect } = require('../../helpers/cookie-audit');

export const TOUCH_DEVICES = [
	{ name: 'iphone', size: { width: 390, height: 844 } },
	{ name: 'ipad', size: { width: 820, height: 1180 } }
] as const;

/** Until no movement with an end has run for a quarter of a second. */
async function atRest(page: Page): Promise<void> {
	await page.waitForFunction(() => {
		const w = window as unknown as { __lastMove?: number };
		const moving = document
			.getAnimations()
			.some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity);
		if (moving || w.__lastMove === undefined) w.__lastMove = performance.now();
		const rested = performance.now() - w.__lastMove > 250;
		if (rested) delete w.__lastMove;
		return rested;
	});
}

export async function pullSteps(page: Page, testInfo: TestInfo, device: string, pull: Pull): Promise<void> {
	const drawer = page.getByTestId('tl-conversation');
	const handle = page.getByTestId('tl-conversation-handle');
	const grab = page.getByTestId('tl-conversation-grab');
	const closed = async (why: string): Promise<void> => {
		await expect(drawer, why).toHaveCount(0);
		await expect(handle).toBeVisible();
		// The closing movement still covers the page; a finger reaches the bar once it has ended.
		await atRest(page);
	};

	await closed('the conversation starts closed');
	await picture(page, testInfo, `closed-${device}`);

	// Everywhere on the bottom bar, as in the prototype: the handle and each of the three buttons.
	for (const start of ['tl-conversation-handle', 'tl-type', 'tl-mic', 'tl-plus']) {
		await pull(page, page.getByTestId(start), -120);
		await expect(drawer, `a pull up from ${start} opens it`).toBeVisible();
		await expect(page.getByTestId('tl-field'), 'and presses no button').toHaveCount(0);
		await expect(page.getByTestId('tl-plus-menu')).toHaveCount(0);
		await picture(page, testInfo, `open-from-${start}-${device}`);
		await pull(page, grab, 120);
		await closed('a pull down closes it');
		await expect(page.getByTestId('tl-toast'), 'no message about a call').toHaveCount(0);
	}

	await pull(page, page.getByTestId('tl-type'), -20);
	await closed('a short move is no pull');
	await expect(page.getByTestId('tl-field')).toHaveCount(0);

	// A tap comes from the browser itself in both engines.
	const at = await handle.boundingBox();
	if (!at) throw new Error('The handle is not on the screen');
	await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
	await expect(drawer, 'a tap on the handle opens it').toBeVisible();
	await picture(page, testInfo, `open-from-tap-${device}`);
	await expect(page.getByText(/not built/i)).toHaveCount(0);
	await pull(page, page.getByTestId('tl-bar'), 120);
	await closed('a pull down on the bar closes it too');
}
