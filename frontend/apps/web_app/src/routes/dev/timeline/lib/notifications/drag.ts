/**
 * The front notice follows the finger or the mouse (design: notifications.js, `ND` and `nEnd`).
 * Far or fast enough upwards it leaves, otherwise it springs back. A drag never counts as a tap.
 */
import type { ActionReturn } from 'svelte/action';

const START_PX = 6;
const FAR_PX = 46;
const FLICK_PX = 14;
const FLICK_SPEED = 0.35;
const DOWN_SHARE = 0.18;
const OUT_MS = 220;
const TAP_GUARD_MS = 60;

export interface DragOptions {
	/** Only the front one can be taken. */
	enabled: boolean;
	/** False for a notice that may not be dismissed: it always springs back. */
	mayLeave: boolean;
	onStart: () => void;
	/** Let go and springing back. */
	onBack: () => void;
	/** Moved out completely. */
	onOut: () => void;
}

/** Pulled down it gives only a little. */
export const followed = (d: number): number => (d > 0 ? d * DOWN_SHARE : d);

/** Opaque until it is almost out. */
export const opacityAt = (d: number): number => Math.max(0.25, Math.min(1, 1 + (d + 48) / 70));

export const leaves = (d: number, ms: number): boolean =>
	d < -FAR_PX || (d < -FLICK_PX && -d / Math.max(ms, 1) > FLICK_SPEED);

export function drag(node: HTMLElement, initial: DragOptions): ActionReturn<DragOptions> {
	let options = initial;
	let held: { pointer: number; y: number; at: number; d: number; moving: boolean } | null = null;
	let noTap = false;
	let guard: ReturnType<typeof setTimeout> | undefined;
	let destroyed = false;

	function down(e: PointerEvent): void {
		if (!options.enabled || held || e.button !== 0) return;
		if ((e.target as Element).closest('[data-no-drag]')) return;
		held = { pointer: e.pointerId, y: e.clientY, at: performance.now(), d: 0, moving: false };
	}

	function move(e: PointerEvent): void {
		if (!held || e.pointerId !== held.pointer) return;
		const d = e.clientY - held.y;
		if (!held.moving) {
			if (Math.abs(d) < START_PX) return;
			held.moving = true;
			clearTimeout(guard);
			noTap = true;
			node.setPointerCapture(e.pointerId);
			options.onStart();
		}
		held.d = followed(d);
		node.style.transform = `translateY(${held.d}px)`;
		node.style.opacity = String(opacityAt(held.d));
	}

	function reset(): void {
		node.style.transform = '';
		node.style.opacity = '';
	}

	function end(e: PointerEvent): void {
		if (!held || e.pointerId !== held.pointer) return;
		const { d, at, moving } = held;
		held = null;
		if (!moving) return;
		guard = setTimeout(() => (noTap = false), TAP_GUARD_MS);
		if (e.type === 'pointercancel' || !options.mayLeave || !leaves(d, performance.now() - at)) {
			options.onBack();
			reset();
			return;
		}
		node.inert = true;
		const out = node.animate(
			[
				{ transform: `translateY(${d}px)`, opacity: node.style.opacity },
				{ transform: 'translateY(-150%)', opacity: 0 }
			],
			{
				duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : OUT_MS,
				easing: 'ease-out',
				fill: 'forwards'
			}
		);
		out.onfinish = () => {
			if (!destroyed) options.onOut();
		};
	}

	function click(e: MouseEvent): void {
		if (!noTap) return;
		e.stopPropagation();
		e.preventDefault();
	}

	/** Without this a mouse drag on a link or the picture starts the browser's own dragging. */
	const native = (e: DragEvent): void => e.preventDefault();

	node.addEventListener('pointerdown', down);
	node.addEventListener('pointermove', move);
	node.addEventListener('pointerup', end);
	node.addEventListener('pointercancel', end);
	node.addEventListener('click', click, true);
	node.addEventListener('dragstart', native);

	return {
		update(next) {
			options = next;
			// A newer notice came in front while this one was held: it steps back into the deck.
			if (!next.enabled && held) {
				const { moving } = held;
				held = null;
				reset();
				if (moving) {
					guard = setTimeout(() => (noTap = false), TAP_GUARD_MS);
					// Not during the update that is running now.
					queueMicrotask(next.onBack);
				}
			}
		},
		destroy() {
			destroyed = true;
			clearTimeout(guard);
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('pointermove', move);
			node.removeEventListener('pointerup', end);
			node.removeEventListener('pointercancel', end);
			node.removeEventListener('click', click, true);
			node.removeEventListener('dragstart', native);
		}
	};
}
