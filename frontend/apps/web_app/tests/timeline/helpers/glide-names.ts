/**
 * Which cards carry a transition name (`c-<card id>`): right now, and at the two moments the browser
 * takes its pictures of a glide. Only the card being opened or closed may have one (CONTRACT.md).
 */
import type { Page } from '@playwright/test';

/** Names in the old screen, and in the new screen once it is drawn. */
export type GlideNames = { before: string[]; after: string[] };
type Watched = Window & { __glideNames?: GlideNames[] };

const namesIn = (): string[] =>
	[...document.querySelectorAll('*')].map((el) => getComputedStyle(el).viewTransitionName).filter((name) => name?.startsWith('c-'));

export const cardNames = (page: Page): Promise<string[]> => page.evaluate(namesIn);

/** The glides since the page was loaded, in their order. */
export const glideNames = (page: Page): Promise<GlideNames[]> => page.evaluate(() => (window as Watched).__glideNames ?? []);

/** Call it before the page is opened; every later load starts with an empty list. */
export async function watchGlides(page: Page): Promise<void> {
	await page.addInitScript(`(() => {
		const names = ${namesIn.toString()};
		const run = document.startViewTransition;
		if (!run) return;
		window.__glideNames = [];
		document.startViewTransition = (change) =>
			run.call(document, async () => {
				const glide = { before: names(), after: [] };
				window.__glideNames.push(glide);
				await change();
				glide.after = names();
			});
	})();`);
}
