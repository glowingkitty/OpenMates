/**
 * Halfway: press and hold a card, or spread two fingers on it, and it grows out of its place to
 * show its details; letting go lets it slide back (concept "From far to close"). Works on every
 * element with `data-card-id` of the timeline and on the opened card's result, so the areas that
 * draw cards need no code for it. Press time and allowed movement are the prototype's.
 *
 * Holding grows by itself, spreading follows the fingers. Bringing two fingers together stays
 * the shell's way to the months. While a card is held, nothing else reacts to the fingers: no
 * scrolling, no swipe to the next project or card, no zoom of the page, no click on letting go.
 */
import { nav } from '../core/nav.svelte';

export interface Box {
	left: number;
	top: number;
	width: number;
}

export const hold = $state<{
	/** Where the card's picture lies on the screen; the held card grows out of it. */
	from: Box | null;
	/** 0 = in its place, 1 = halfway view. */
	grown: number;
	/** Moves by itself (hold, letting go) instead of following the fingers. */
	gliding: boolean;
}>({ from: null, grown: 0, gliding: false });

const PRESS_MS = 420;
const STILL_PX = 9;
/** Fingers this much further apart mean spreading. */
const SPREAD_PX = 8;
/** Growing to the halfway view takes at least this much spreading, also for an already large card. */
const LEAST_SPREAD = 0.45;
/** Same as the duration of the glide in HoldView. */
export const GLIDE_MS = 550;

/** Cards, not the small pictures of the rail and not the frame of the opened card. */
const CARD = '[data-testid="tl-card"][data-card-id], [data-testid="tl-result-holder"][data-card-id]';

/** Marks that card, so that its picture and name are not seen twice (styles in HoldView). */
const LIFTED = 'data-lifted';

interface Press {
	id: string;
	card: HTMLElement;
	x: number;
	y: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	/** Distance of the two fingers at the start; 0 with one finger. */
	apart: number;
	/** Growth of the card's picture up to the halfway view, as a factor. */
	reach: number;
}

const reduced = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

function pictureOf(card: HTMLElement): HTMLElement {
	return card.querySelector<HTMLElement>('.pic') ?? card;
}

export function halfwayWidth(): number {
	return Math.min(window.innerWidth - 28, 520) - 18;
}

/** Listens on the whole page; returns the function that stops it. */
export function watchHolding(): () => void {
	let press: Press | null = null;
	let active = false;
	let suppressClick = false;
	let closing: ReturnType<typeof setTimeout> | undefined;
	/** The card whose place is empty while its halfway view is on the screen. */
	let lifted: HTMLElement | null = null;

	function pressOn(target: EventTarget | null, x: number, y: number): Press | null {
		const card = target instanceof Element ? target.closest<HTMLElement>(CARD) : null;
		const id = card?.dataset.cardId;
		// On an opened result the pen draws; then a finger is a line.
		if (!card || !id || (nav.pen && card.dataset.testid === 'tl-result-holder')) return null;
		return { id, card, x, y, timer: undefined, apart: 0, reach: 0 };
	}

	function forget(): void {
		clearTimeout(press?.timer);
		press = null;
	}

	function leavePlace(card: HTMLElement | null): void {
		lifted?.removeAttribute(LIFTED);
		lifted = card;
		lifted?.setAttribute(LIFTED, '');
	}

	function lift(p: Press, gliding: boolean): void {
		clearTimeout(p.timer);
		clearTimeout(closing);
		const box = pictureOf(p.card).getBoundingClientRect();
		p.reach = Math.max(halfwayWidth() / box.width - 1, LEAST_SPREAD);
		hold.from = { left: box.left, top: box.top, width: box.width };
		hold.gliding = gliding;
		hold.grown = gliding ? 1 : 0;
		nav.hold = p.id;
		leavePlace(p.card);
		active = true;
	}

	function letGo(): void {
		if (active) {
			active = false;
			suppressClick = true;
			const still = hold.grown === 0 || reduced();
			hold.gliding = true;
			hold.grown = 0;
			closing = setTimeout(() => {
				nav.hold = null;
				hold.from = null;
				leavePlace(null);
			}, still ? 0 : GLIDE_MS);
		}
		forget();
	}

	function begin(p: Press | null): void {
		forget();
		press = p;
		if (p) p.timer = setTimeout(() => lift(p, true), PRESS_MS);
	}

	const span = (t: TouchList): number => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

	function touchStart(e: TouchEvent): void {
		suppressClick = false;
		if (active) return;
		const t = e.touches;
		if (t.length === 1) {
			begin(pressOn(e.target, t[0].clientX, t[0].clientY));
			return;
		}
		forget();
		if (t.length !== 2) return;
		// The card between the fingers, else the one under the first finger.
		const x = (t[0].clientX + t[1].clientX) / 2;
		const y = (t[0].clientY + t[1].clientY) / 2;
		press = pressOn(document.elementFromPoint(x, y), x, y) ?? pressOn(t[0].target, x, y);
		if (press) press.apart = span(t);
	}

	function touchMove(e: TouchEvent): void {
		if (!press) return;
		if (press.apart > 0 && e.touches.length === 2) {
			// The page itself must not zoom under the fingers.
			if (e.cancelable) e.preventDefault();
			const now = span(e.touches);
			if (!active && now - press.apart > SPREAD_PX) lift(press, false);
			if (active) hold.grown = Math.max(0, Math.min(1, (now / press.apart - 1) / press.reach));
		} else if (active) {
			if (e.cancelable) e.preventDefault();
		} else if (Math.hypot(e.touches[0].clientX - press.x, e.touches[0].clientY - press.y) > STILL_PX) {
			forget();
		}
		if (active) e.stopPropagation();
	}

	function touchEnd(e: TouchEvent): void {
		if (active && e.cancelable) e.preventDefault();
		letGo();
	}

	function mouseDown(e: PointerEvent): void {
		if (e.pointerType !== 'mouse') return;
		suppressClick = false;
		if (e.button === 0 && !active) begin(pressOn(e.target, e.clientX, e.clientY));
	}

	function pointerMove(e: PointerEvent): void {
		if (active) e.stopPropagation();
		else if (press && e.pointerType === 'mouse' && Math.hypot(e.clientX - press.x, e.clientY - press.y) > STILL_PX) forget();
	}

	function mouseUp(e: PointerEvent): void {
		if (e.pointerType === 'mouse') letGo();
	}

	function click(e: MouseEvent): void {
		if (!suppressClick) return;
		suppressClick = false;
		e.preventDefault();
		e.stopPropagation();
	}

	/** The system's own menu and dragging of pictures would end the hold. */
	function own(e: Event): void {
		if (press || active) e.preventDefault();
	}

	const stop = new AbortController();
	const on = <K extends keyof WindowEventMap>(name: K, fn: (e: WindowEventMap[K]) => void): void =>
		window.addEventListener(name, fn, { capture: true, passive: false, signal: stop.signal });
	on('touchstart', touchStart);
	on('touchmove', touchMove);
	on('touchend', touchEnd);
	on('touchcancel', letGo);
	on('pointerdown', mouseDown);
	on('pointermove', pointerMove);
	on('pointerup', mouseUp);
	on('click', click);
	on('contextmenu', own);
	on('dragstart', own);
	// Only the window itself: pressing a card also takes the focus from what was tapped before.
	on('blur', (e) => {
		if (e.target === window) letGo();
	});
	// Safari's own zoom gesture; other browsers do not have it.
	window.addEventListener('gesturestart', own, { capture: true, passive: false, signal: stop.signal });
	return () => {
		stop.abort();
		forget();
		clearTimeout(closing);
		active = false;
		nav.hold = null;
		hold.from = null;
		leavePlace(null);
	};
}
