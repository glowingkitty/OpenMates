/**
 * Where a full view grows from: the picture, preview or file the user has just pressed.
 * The existing previews announce an opening without saying where they lie, so the last press
 * is remembered. Opened without a press (keyboard, a link), the view grows from the middle.
 */
import { cubicOut } from 'svelte/easing';

/** The prototype's glide: .55 s, cubic-bezier(.2,.8,.2,1). */
export const GROW_MS = 550;
const RECENT_MS = 1500;
const PRESSED = '.unified-embed-preview, [data-testid="tl-result-holder"], [data-testid="tl-card"], button, a';

let last: { rect: DOMRect; at: number } | null = null;

/** Watches presses while mounted; returns the function that stops it. */
export function watchPresses(): () => void {
	const onPress = (e: PointerEvent): void => {
		const target = e.target instanceof Element ? e.target : null;
		// Presses inside an open full view are not where the view came from.
		if (!target || target.closest('[data-full-frame]')) return;
		const from = target.closest('[data-embed-id]') ?? target.closest(PRESSED) ?? target;
		last = { rect: from.getBoundingClientRect(), at: performance.now() };
	};
	window.addEventListener('pointerdown', onPress, true);
	return () => window.removeEventListener('pointerdown', onPress, true);
}

export function pressedPlace(): DOMRect | null {
	return last && performance.now() - last.at < RECENT_MS ? last.rect : null;
}

/** Svelte transition: from the pressed place to the whole screen and back to it. */
export function grow(node: Element, { from }: { from: DOMRect | null }): { duration: number; easing: (t: number) => number; css: (t: number) => string } {
	const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
	const all = node.getBoundingClientRect();
	const scale = from ? Math.max(0.08, Math.min(1, from.width / Math.max(1, all.width))) : 0.92;
	const x = from ? from.left + from.width / 2 - (all.left + all.width / 2) : 0;
	const y = from ? from.top + from.height / 2 - (all.top + all.height / 2) : 0;
	return {
		duration: reduced ? 0 : GROW_MS,
		easing: glide,
		css: (t) =>
			`transform: translate(${x * (1 - t)}px, ${y * (1 - t)}px) scale(${scale + (1 - scale) * t}); opacity: ${Math.min(1, t * 2.5)};`
	};
}

/** cubic-bezier(.2,.8,.2,1), solved for time. */
export function glide(t: number): number {
	if (t <= 0 || t >= 1) return cubicOut(t);
	const curve = (a: number, b: number, s: number): number => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
	let low = 0;
	let high = 1;
	for (let i = 0; i < 24; i++) {
		const middle = (low + high) / 2;
		if (curve(0.2, 0.2, middle) < t) low = middle;
		else high = middle;
	}
	return curve(0.8, 1, (low + high) / 2);
}
