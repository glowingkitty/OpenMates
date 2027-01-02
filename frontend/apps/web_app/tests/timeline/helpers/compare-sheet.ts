/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/** One picture of /dev/timeline beside the same screen of the design, and what is plainly wrong on it. */
import type { Page } from '@playwright/test';
import type { Device } from './webkit-devices';

const { expect } = require('@playwright/test');
const { settled } = require('./settled');
const { hasOwnDesign } = require('./webkit-devices');

const BASE = process.env.PLAYWRIGHT_TEST_BASE_URL || '';

export interface Look {
	layout: string;
	cards: number;
	cardWidths: number[];
	withoutPicture: string[];
	withoutName: number;
	nowEmpty: boolean;
	cutOff: string[];
}

/** Closes the current app's own notices, which lie over the timeline. */
async function closeNotices(page: Page): Promise<number> {
	const dismiss = page.getByTestId('notification-dismiss');
	let closed = 0;
	while (closed < 10 && (await dismiss.count())) {
		// A notice may leave by itself between the count and the click.
		await dismiss.first().click({ timeout: 2_000 }).catch(() => undefined);
		await settled(page);
		closed++;
	}
	return closed;
}

export async function openTimeline(page: Page, dark: boolean): Promise<void> {
	await page.goto(`${BASE}/dev/timeline?day=day&theme=${dark ? 'dark' : 'light'}`);
	await expect(page.getByTestId('tl-ready')).toBeVisible({ timeout: 90_000 });
	await expect(page.getByTestId('tl-card').first()).toBeVisible({ timeout: 30_000 });
	const closed = await closeNotices(page);
	if (closed) console.log(`[timeline-devices] closed ${closed} notices of the current app`);
	await page.evaluate(() => document.fonts.ready);
	// Card pictures arrive after the cards.
	await settled(page, 2_000, 20_000);
}

/** What a person would call wrong without knowing the design, for the cards on screen. */
export async function look(page: Page): Promise<Look> {
	return page.evaluate(() => {
		const W = window.innerWidth;
		const H = window.innerHeight;
		const root = document.querySelector('.tl-root');
		const onScreen = (el: Element) => {
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.bottom > 0 && r.top < H;
		};
		const cards = [...document.querySelectorAll('[data-testid="tl-card"]')].filter(onScreen);
		const name = (el: Element) => el.querySelector('h3')?.textContent?.trim() ?? '';
		const cutOff = [...cards, ...document.querySelectorAll('[data-testid="tl-top"] button:not([data-testid="tl-project-name"]), [data-testid="tl-bottom"] button')]
			.filter((el) => {
				const r = el.getBoundingClientRect();
				return r.width > 0 && (r.left < -1 || r.right > W + 1);
			})
			.map((el) => name(el) || el.getAttribute('data-testid') || el.tagName);
		if (document.documentElement.scrollWidth > W + 1) cutOff.push(`the page is ${document.documentElement.scrollWidth} px wide`);
		const empty = document.querySelector('[data-testid="tl-now-empty"]');
		return {
			layout: ['phone', 'pad', 'lap'].filter((c) => root?.classList.contains(c)).join(' ') || '?',
			cards: cards.length,
			cardWidths: [...new Set(cards.map((el) => Math.round(el.getBoundingClientRect().width)))],
			// The place of the picture shows a plain field: marked `none`, or nothing drawn into it yet.
			withoutPicture: cards
				.filter((el) => {
					const pic = el.querySelector('.pic');
					return !pic || pic.classList.contains('none') || (pic.hasAttribute('data-testid') && !pic.hasAttribute('data-picture'));
				})
				.map(name),
			withoutName: cards.filter((el) => !name(el)).length,
			nowEmpty: !!empty && onScreen(empty),
			cutOff
		};
	});
}

export async function sheet(composer: Page, left: Buffer, right: Buffer, title: string, device: Device, account: string): Promise<Buffer> {
	const height = Math.min(1000, device.height);
	const img = (picture: Buffer) => `<img style="height:${height}px;display:block" src="data:image/png;base64,${picture.toString('base64')}">`;
	await composer.setViewportSize({ width: Math.ceil((device.width * height * 2) / device.height) + 60, height: height + 90 });
	const design = hasOwnDesign(device) ? 'design (prototype)' : `design: no iPad layout exists, its ${device.width < 700 ? 'phone' : 'laptop'} layout at this size`;
	await composer.setContent(`<!doctype html><html><body style="margin:0;background:#8a8f99;font:14px sans-serif;color:#fff">
<div style="padding:10px 16px;font-weight:600">${title}</div><div style="display:flex;gap:28px;padding:0 16px 16px">
<div>${img(left)}<p style="margin:6px 0 0">${design}</p></div><div>${img(right)}<p style="margin:6px 0 0">/dev/timeline, ${account}</p></div></div></body></html>`);
	await composer.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
	return composer.screenshot({ type: 'jpeg', quality: 86, fullPage: true });
}
