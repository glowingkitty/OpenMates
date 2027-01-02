/** Finds what a small or wide screen cuts: content over the window's edge, and words that do not fit their button or title. */
import type { Page } from '@playwright/test';

/** Names of what is cut. `swiped` selects parts that may be moved sideways; they are left out. */
export function cutContent(page: Page, swiped: string): Promise<string[]> {
	return page.evaluate((skip) => {
		const name = (el: Element) => `${el.tagName} ${el.className} ${(el.textContent ?? '').trim().slice(0, 40)}`;
		const seen = [...document.querySelectorAll('.tl-root :is(h1, h2, h3, p, b, small, button, .ttl, .pic, .mos, .fm)')].filter(
			(el) => !el.closest(skip) && el.getBoundingClientRect().width > 0
		);
		const over = seen.filter((el) => {
			const { left, right } = el.getBoundingClientRect();
			return left < 0 || right > window.innerWidth + 0.5;
		});
		// A title that ends in "…" on purpose is not cut.
		const tight = seen.filter(
			(el) => el.matches('h1, h2, h3, button, .ttl') && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis'
		);
		return [...over.map((el) => `over the edge: ${name(el)}`), ...tight.map((el) => `does not fit: ${name(el)}`)];
	}, swiped);
}
