/**
 * How a notice comes and goes (design: notifications.css, `nin` and `nout`). The browser runs the
 * curves itself. Svelte only keeps a leaving notice in the page until its movement is over.
 */
import type { TransitionConfig } from 'svelte/transition';

const IN_MS = 500;
const OUT_MS = 350;
/** With others in the deck the front changes in place, as long as a change of view (`--tl-move`). */
const STEP_MS = 550;
const STEP_EASING = 'cubic-bezier(.2,.8,.2,1)';

export interface Leaving {
	/** It was dragged out: its movement has already happened. */
	dragged: boolean;
	/** Nothing waits behind it, so it leaves upwards; otherwise it fades and the next steps forward. */
	last: boolean;
}

/** A picture that is not decoded by then appears while the notice already moves. */
const PICTURE_MS = 250;

const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Holds the movement at its first frame until the picture can be drawn, so it never pops in later. */
function withPicture(node: HTMLElement, moves: Animation[]): void {
	const style = node.querySelector<HTMLElement>('.shot')?.style.backgroundImage ?? '';
	const url = /^url\("?(.*?)"?\)$/.exec(style)?.[1];
	if (!url) return;
	for (const move of moves) move.pause();
	const start = (): void => {
		clearTimeout(limit);
		for (const move of moves) if (move.playState === 'paused') move.play();
	};
	const limit = setTimeout(start, PICTURE_MS);
	const picture = new Image();
	picture.src = url;
	// A picture that cannot be decoded must not keep the notice away.
	picture.decode().then(start, start);
}

export function enter(node: HTMLElement, { first }: { first: boolean }): TransitionConfig {
	if (still()) return { duration: 0 };
	if (first) {
		const easing = 'cubic-bezier(.2,.9,.25,1)';
		withPicture(node, [
			node.animate([{ transform: 'translateY(-130%)' }, { transform: 'none' }], { duration: IN_MS, easing, fill: 'backwards' }),
			node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: IN_MS * 0.6, easing, fill: 'backwards' })
		]);
	} else {
		// X and number stay as they are while the card under them changes; only a new number fades in.
		const number = node.querySelector<HTMLElement>('.ncnt');
		const parts = [node.querySelector<HTMLElement>('.ntf'), number?.textContent === '2' ? number : null];
		withPicture(
			node,
			parts
				.filter((part) => part !== null)
				.map((part) => part.animate([{ opacity: 0 }, { opacity: 1 }], { duration: STEP_MS, easing: STEP_EASING, fill: 'backwards' }))
		);
	}
	return { duration: 0 };
}

export function leave(node: HTMLElement, how: () => Leaving): TransitionConfig {
	const { dragged, last } = how();
	// The next one decides the height of the deck from now on.
	node.classList.add('gone');
	node.inert = true;
	node.setAttribute('aria-hidden', 'true');
	if (dragged || still()) return { duration: 0 };
	if (last) {
		node.animate([{ opacity: 0, transform: 'translateY(-130%)' }], {
			duration: OUT_MS,
			easing: 'cubic-bezier(.5,0,.8,.4)',
			fill: 'forwards'
		});
		return { duration: OUT_MS };
	}
	node.animate([{ opacity: 0 }], { duration: STEP_MS, easing: STEP_EASING, fill: 'forwards' });
	const deck = node.parentElement;
	// The next one is in its place at once and only blends in; it glides forward only during a drag.
	queueMicrotask(() => {
		for (const next of deck?.querySelectorAll<HTMLElement>('.ndk:not(.gone)') ?? [])
			for (const move of next.getAnimations()) if (move instanceof CSSTransition) move.finish();
	});
	return { duration: STEP_MS };
}
