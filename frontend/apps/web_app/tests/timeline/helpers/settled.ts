/**
 * Waits that follow what the page does instead of a fixed time: until nothing moves any more
 * (pictures, the end of a gesture) or for a number of drawn frames (pacing a scroll).
 */
import type { Page } from '@playwright/test';

/**
 * Resolves once no element was added, removed or restyled, nothing scrolled and no finite
 * animation ran for `quietMs`. Endless animations (a running card) do not count. A page that
 * never rests resolves with `false` after `maxMs`, so the caller can say so.
 */
export async function settled(page: Page, quietMs = 250, maxMs = 5_000): Promise<boolean> {
	return page.evaluate(
		({ quiet, max }) =>
			new Promise<boolean>((resolve) => {
				const start = performance.now();
				let last = start;
				const moved = () => (last = performance.now());
				const observer = new MutationObserver(moved);
				observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
				document.addEventListener('scroll', moved, { capture: true, passive: true });
				const done = (rested: boolean) => {
					observer.disconnect();
					document.removeEventListener('scroll', moved, { capture: true });
					resolve(rested);
				};
				const check = () => {
					const now = performance.now();
					const animating = document
						.getAnimations()
						.some((a) => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity);
					if (animating) last = now;
					if (now - last >= quiet) done(true);
					else if (now - start >= max) done(false);
					else requestAnimationFrame(check);
				};
				requestAnimationFrame(check);
			}),
		{ quiet: quietMs, max: maxMs }
	);
}

/** Resolves after the page has drawn `count` frames. */
export async function drawnFrames(page: Page, count: number): Promise<void> {
	await page.evaluate(
		(frames) =>
			new Promise<void>((resolve) => {
				const next = (left: number) => (left > 0 ? requestAnimationFrame(() => next(left - 1)) : resolve());
				next(frames);
			}),
		count
	);
}
