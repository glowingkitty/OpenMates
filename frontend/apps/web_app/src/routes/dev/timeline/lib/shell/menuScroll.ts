/**
 * The current app's menus ask to be closed on every scroll. The opened chat also scrolls by itself,
 * when an answer or its picture arrives or its own size changes; a menu stays open then. Only a
 * scroll by the person closes it: with the wheel, a finger or the keys.
 */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
/** A swipe rolls on for a moment after the finger has left. */
const ROLLS_ON_MS = 1_000;

export interface MenuScroll {
	/** A menu opens now: what the person scrolled before does not count for it. */
	opened(): void;
	/** Asked while the menu wants to be closed: the chat is scrolling by itself. */
	bySelf(): boolean;
	stop(): void;
}

export function watchMenuScroll(target: EventTarget, now: () => number = () => performance.now()): MenuScroll {
	let person = -Infinity;
	let self = false;
	const scrolls = (): void => void (person = now());
	const presses = (e: Event): void => {
		if (SCROLL_KEYS.has((e as KeyboardEvent).key)) scrolls();
	};
	// The menu listens on the document, so the window hears of it first.
	const scrolled = (): void => {
		self = now() - person > ROLLS_ON_MS;
		setTimeout(() => (self = false));
	};
	const heard: [string, (e: Event) => void][] = [['wheel', scrolls], ['touchmove', scrolls], ['keydown', presses], ['scroll', scrolled]];
	for (const [name, listener] of heard) target.addEventListener(name, listener, { capture: true, passive: true });
	return {
		opened: () => void (person = -Infinity),
		bySelf: () => self,
		stop: () => heard.forEach(([name, listener]) => target.removeEventListener(name, listener, { capture: true }))
	};
}
