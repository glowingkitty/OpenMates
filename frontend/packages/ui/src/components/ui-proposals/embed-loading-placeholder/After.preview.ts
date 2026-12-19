// figma-visual-proof: not-required (UI proposal fixture; reviewed by the owner on /dev/preview/compare)
/**
 * Fixture for the embed loading placeholder proposal (TASK-3650): an assistant answer with
 * Python code cards, opened while the card data loads.
 * Access at: /dev/preview/ui-proposals/embed-loading-placeholder/After
 */
const proposed = { behaviour: 'proposed', phase: 'loop', layout: 'single', isMobile: false, loadDelayMs: 700 };

export default proposed;
export const variants = {
	proposed,
	current: { ...proposed, behaviour: 'current' },
	proposedGroup: { ...proposed, layout: 'group' },
	currentGroup: { ...proposed, behaviour: 'current', layout: 'group' },
	proposedMobile: { ...proposed, isMobile: true },
	placeholderOnly: { ...proposed, phase: 'placeholder' },
	placeholderGroup: { ...proposed, phase: 'placeholder', layout: 'group' },
	placeholderMobile: { ...proposed, phase: 'placeholder', isMobile: true },
	loaded: { ...proposed, phase: 'loaded' },
	loadedMobile: { ...proposed, phase: 'loaded', isMobile: true },
	currentEmpty: { ...proposed, behaviour: 'current', phase: 'placeholder' },
	currentLoaded: { ...proposed, behaviour: 'current', phase: 'loaded' }
};
