/**
 * The way to Now when a new question starts: from anywhere in the list the view glides to the large
 * card. Written frame by frame, because the list changes on the way: the new card arrives, rows get
 * their real height, the keyboard leaves. Each frame aims at where Now stands then. Reduced motion:
 * there at once.
 */
import { nowTop } from './hold';

const GLIDE_MS = 520;
/** Sending a question keeps the device busy; a late frame moves the view no further than this much time. */
const FRAME_MS = 50;
/** The first question of a list has no Now until its card is there; it is waited for this long. */
const WAIT_MS = 10_000;

const ease = (p: number): number => 1 - (1 - p) ** 3;

/** Starts the glide; `arrived` is called at Now and not after a stop. Returns the function that stops it. */
export function glideToNow(sc: HTMLElement, lap: () => boolean, arrived: () => void): () => void {
	const ms = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : GLIDE_MS;
	const begun = performance.now();
	const from = sc.scrollTop;
	let last: number | null = null;
	let gone = 0;
	let frame = 0;
	const step = (): void => {
		const t = performance.now();
		const to = nowTop(sc, lap());
		if (to === null) {
			if (t - begun < WAIT_MS) frame = requestAnimationFrame(step);
			else arrived();
			return;
		}
		if (last !== null) gone += Math.min(FRAME_MS, t - last);
		last = t;
		const p = ms ? Math.min(1, gone / ms) : 1;
		sc.scrollTop = from + (to - from) * ease(p);
		if (p < 1) frame = requestAnimationFrame(step);
		else arrived();
	};
	step();
	return () => cancelAnimationFrame(frame);
}
