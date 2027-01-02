/**
 * Whether the list was scrolled away from Now, for parts outside the list: the big button gets
 * smaller then (prototype `fx`, class `s`), and the strip with the next plan folds away. Written by TimelineView only.
 */
class Scrolled {
	/** Now is more than 330 px below the top edge of the list. False without a timeline on screen. */
	far = $state(false);
	/** Next is well in view: what repeats it outside the list steps back (prototype `fx`, `v > .4`). */
	next = $state(false);
}
export const scrolled = new Scrolled();
