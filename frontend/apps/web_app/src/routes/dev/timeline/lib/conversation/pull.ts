/**
 * Pulling the conversation up and down (prototype: pointerdown on `.grab,.cb,.bar`). A pull
 * may begin anywhere on the bottom bar or on a handle and counts when it ends more than 36 px
 * away. Fingers are read from touch events: a browser that starts to scroll takes the pointer
 * away (`pointercancel`), while a touch stays ours once its first move is claimed.
 */
const PULL_PX = 36;
/** A finger that moved this far up or down is pulling, not tapping. */
const CLAIM_PX = 8;
/** The click that a browser sends after a pull must not press the button below it. */
const CLICK_MS = 50;

const PLACES = [
	'tl-conversation-handle',
	'tl-conversation-grab',
	'tl-bar',
	'tl-call-bar'
]
	.map((id) => `[data-testid="${id}"]`)
	.join(',');

export interface PullActions {
	/** False while the bar has another use, such as dictation. */
	allowed(): boolean;
	up(): void;
	down(): void;
}

/** Listens until the returned function is called. */
export function watchPull(actions: PullActions): () => void {
	let start: { x: number; y: number } | null = null;
	let pulledAt = -Infinity;

	const begins = (target: EventTarget | null): boolean =>
		target instanceof Element && target.closest(PLACES) !== null;

	function end(y: number): void {
		if (!start) return;
		const up = start.y - y;
		start = null;
		if (Math.abs(up) <= PULL_PX || !actions.allowed()) return;
		pulledAt = performance.now();
		if (up > 0) actions.up();
		else actions.down();
	}

	function touchStart(e: TouchEvent): void {
		// A second finger is a pinch.
		const touch = e.touches.length === 1 && begins(e.target) ? e.touches[0] : null;
		start = touch && { x: touch.clientX, y: touch.clientY };
	}
	function touchMove(e: TouchEvent): void {
		if (!start || !e.cancelable) return;
		const dx = Math.abs(e.touches[0].clientX - start.x);
		const dy = Math.abs(e.touches[0].clientY - start.y);
		if (dy > CLAIM_PX && dy > dx) e.preventDefault();
	}
	function touchEnd(e: TouchEvent): void {
		const touch = e.changedTouches[0];
		if (touch) end(touch.clientY);
	}
	const forget = (): void => {
		start = null;
	};

	function mouseDown(e: PointerEvent): void {
		if (e.pointerType === 'touch') return;
		start = e.button === 0 && begins(e.target) ? { x: e.clientX, y: e.clientY } : null;
	}
	function mouseUp(e: PointerEvent): void {
		if (e.pointerType !== 'touch') end(e.clientY);
	}
	function mouseCancel(e: PointerEvent): void {
		if (e.pointerType !== 'touch') forget();
	}

	function click(e: MouseEvent): void {
		if (performance.now() - pulledAt > CLICK_MS) return;
		pulledAt = -Infinity;
		e.preventDefault();
		e.stopPropagation();
	}

	const off = new AbortController();
	const { signal } = off;
	window.addEventListener('touchstart', touchStart, { passive: true, signal });
	window.addEventListener('touchmove', touchMove, { passive: false, signal });
	window.addEventListener('touchend', touchEnd, { signal });
	window.addEventListener('touchcancel', forget, { signal });
	window.addEventListener('pointerdown', mouseDown, { signal });
	window.addEventListener('pointerup', mouseUp, { signal });
	window.addEventListener('pointercancel', mouseCancel, { signal });
	window.addEventListener('click', click, { capture: true, signal });
	return () => off.abort();
}
