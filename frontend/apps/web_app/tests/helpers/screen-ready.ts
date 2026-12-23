/**
 * Proof screenshots show the finished screen: every font is loaded and every
 * icon the visible page draws (CSS masks and background images, `<img>`
 * elements) has loaded. A missing icon fails the check instead of producing a
 * screenshot with empty coloured squares (owner, 22 Dec: settings icons looked
 * missing in the iPad proof screenshots).
 *
 * Specification: specifications/features/apple-web-interface/specification.yml
 */
import { expect, type Page } from '@playwright/test';

/** Waits for fonts and icons of the visible page; fails naming each icon that did not load. */
export async function expectIconsAndFontsLoaded(page: Page): Promise<void> {
	const missing = await page.evaluate(async () => {
		await document.fonts.ready;
		const urls = new Set<string>();
		const add = (value: string) => {
			for (const match of value.matchAll(/url\(["']?([^"')]+)["']?\)/g)) {
				// data: images are inline; '#id' points inside an SVG (clip paths, gradients).
				if (match[1].startsWith('data:')) continue;
				const target = new URL(match[1], location.href);
				const sameDocument = target.origin === location.origin && target.pathname === '/' && !!target.hash;
				if (!match[1].startsWith('#') && !match[1].startsWith('%23') && !sameDocument) urls.add(target.href);
			}
		};
		const visible = (element: Element) => {
			const rect = element.getBoundingClientRect();
			return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
				&& rect.top < innerHeight && rect.left < innerWidth;
		};
		const problems: string[] = [];
		for (const element of Array.from(document.querySelectorAll('body *'))) {
			if (element instanceof SVGElement && !(element instanceof SVGSVGElement)) continue;
			if (!visible(element)) continue;
			for (const pseudo of [null, '::before', '::after']) {
				const style = getComputedStyle(element, pseudo);
				if (pseudo && style.content === 'none') continue;
				add(style.maskImage || style.webkitMaskImage || '');
				add(style.backgroundImage || '');
			}
			if (element instanceof HTMLImageElement && element.currentSrc) {
				await element.decode().catch(() => problems.push(`img ${new URL(element.currentSrc).pathname}`));
			}
		}
		await Promise.all(Array.from(urls, async (url) => {
			const path = new URL(url).pathname;
			const response = await fetch(url).catch(() => null);
			if (!response?.ok) {
				problems.push(`${path} answered ${response?.status ?? 'nothing'}`);
				return;
			}
			const body = await response.blob();
			if (body.size === 0) problems.push(`${path} is empty`);
			const image = new Image();
			image.src = url;
			await image.decode().catch(() => problems.push(`${path} is not an image`));
		}));
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		return problems.sort();
	});
	expect(missing, 'icons and images of the visible page that did not load').toEqual([]);
}
