/** When the strip with the next plan stands above the input, and when it steps back for the list. */

/** Height of the strip in px: its picture and the space around it. */
export const STRIP_PX = 64;
/** Share of Next that is in view (prototype `fx`: `v > .4`). */
const IN_VIEW = 0.4;
/** So close to its end the list is over; the strip stays away there. */
const AT_END_PX = 8;

/**
 * Whether the list itself shows what comes next, so that the strip folds away. `inView`: 0 to 1, how far Next
 * scrolled in; `left`: how far the list can still scroll; `folded`: how it is now. The list gets higher by the
 * strip when that folds. It folds while there is that much left to scroll, so the end of the list never jumps.
 */
export function foldsAway(inView: number, left: number, folded: boolean): boolean {
	return inView > IN_VIEW || left <= (folded ? AT_END_PX : STRIP_PX);
}
