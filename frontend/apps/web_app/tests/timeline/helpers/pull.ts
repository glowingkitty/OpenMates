/**
 * Pulls the conversation up or down with one finger.
 *
 * `fingerInChromium` sends touches through the browser's own input (CDP), so the browser decides
 * about scrolling, taps and cancelled pointers as on a device. Playwright has no such way in
 * WebKit: `eventsInWebKit` hands the page real `TouchEvent`s made by the test, which proves the
 * page's own code in that engine, not how an iPad's system reads the finger.
 */
import type { Locator, Page } from '@playwright/test';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- The shared helper is CommonJS.
const { expect } = require('../../helpers/cookie-audit');

const STEPS = 8;

export type Pull = (page: Page, from: Locator, dy: number) => Promise<void>;

/**
 * The middle of the element, once a finger there really reaches it: while the page still glides
 * from one state to the next, the picture of the glide lies on top and takes every touch.
 */
async function middle(from: Locator): Promise<{ x: number; y: number }> {
	await expect
		.poll(
			() =>
				from.evaluate((el: Element) => {
					const box = el.getBoundingClientRect();
					const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
					return !!top && el.contains(top);
				}),
			{ message: 'the finger reaches the element' }
		)
		.toBe(true);
	const box = await from.boundingBox();
	if (!box) throw new Error('Nothing to pull: the element is not on the screen');
	return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

export const fingerInChromium: Pull = async (page, from, dy) => {
	const { x, y } = await middle(from);
	const input = await page.context().newCDPSession(page);
	await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
	for (let i = 1; i <= STEPS; i++) {
		await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (dy * i) / STEPS }] });
	}
	await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
	await input.detach();
};

export const eventsInWebKit: Pull = async (page, from, dy) => {
	const { x, y } = await middle(from);
	const target = (await page.evaluateHandle(([px, py]) => document.elementFromPoint(px, py), [x, y])).asElement();
	if (!target) throw new Error('Nothing lies under the finger');
	const fire = (type: string, at: number, down: boolean): Promise<void> => {
		const touch = { identifier: 1, clientX: x, clientY: at };
		const touches = down ? [touch] : [];
		return target.dispatchEvent(type, { bubbles: true, cancelable: true, touches, targetTouches: touches, changedTouches: [touch] });
	};
	await fire('touchstart', y, true);
	for (let i = 1; i <= STEPS; i++) await fire('touchmove', y + (dy * i) / STEPS, true);
	await fire('touchend', y + dy, false);
};
