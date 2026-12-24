/**
 * Whether the list was scrolled away from Now, for parts outside the list: the big button gets
 * smaller then (prototype `fx`, class `s`). Written by TimelineView only.
 */
class Scrolled {
	/** Now is more than 330 px below the top edge of the list. False without a timeline on screen. */
	far = $state(false);
}
export const scrolled = new Scrolled();
