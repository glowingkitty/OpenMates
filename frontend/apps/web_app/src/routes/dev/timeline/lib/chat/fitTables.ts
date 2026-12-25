/**
 * A table in an answer always fits its bubble, so nobody has to push it sideways on a phone. The
 * words wrap first; when the longest words are still wider than the bubble, the table gets smaller
 * cells, then smaller words, and only a table with very many columns breaks inside a word.
 */

/** From the normal look (none) to the narrowest one; the styles are in ChatThread. */
const STEPS = ['', 'small-cells', 'small-words', 'break'] as const;

const tooWide = (el: Element): boolean => [...el.querySelectorAll('table')].some((t) => t.scrollWidth > t.clientWidth + 1);

/** The step is on the answer and not on the table: the table belongs to the editor that draws the answer. */
export function fitTables(el: HTMLElement): { destroy: () => void } {
	const fit = (): void => {
		if (!el.querySelector('table')) return;
		for (const step of STEPS) {
			el.dataset.tables = step;
			if (!tooWide(el)) return;
		}
	};
	let width = 0;
	const sized = new ResizeObserver(([entry]) => {
		if (entry.contentRect.width === width) return;
		width = entry.contentRect.width;
		fit();
	});
	const changed = new MutationObserver(fit);
	sized.observe(el);
	changed.observe(el, { childList: true, characterData: true, subtree: true });
	fit();
	return {
		destroy: () => {
			sized.disconnect();
			changed.disconnect();
		}
	};
}
