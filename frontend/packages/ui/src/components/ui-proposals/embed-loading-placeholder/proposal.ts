import type { UiProposal } from '../types';

/** Owner requirement 19 Dec (TASK-3650): chat text at once, embeds fade in later, nothing pops in. */
const proposal: UiProposal = {
	title: 'Embed previews load without pop-in: final-size placeholder, then fade in',
	summary:
		'Left: today, an opened chat shows its text with an empty gap; the card then appears and pushes the text below it down. Right: a placeholder of the final card size (300x200, mobile 150x290, same corners, colour and shadow) shows at once with shimmering skeleton lines, and the card fades in over it in the same place, so no text moves. Same for inline groups. Both sides replay the open every few seconds. Variants: proposedGroup, proposedMobile, placeholderOnly.',
	reuses: [
		'embeds/UnifiedEmbedPreview (card size, radius, colour, shadow)',
		'embeds/BasicInfosBar (bottom bar shape and its processing shimmer)',
		'embeds/code/CodeEmbedPreview (the real card that fades in)'
	],
	before: { component: 'ui-proposals/embed-loading-placeholder/After', variant: 'current' },
	after: { component: 'ui-proposals/embed-loading-placeholder/After', variant: 'proposed' },
	width: 520,
	height: 520
};

export default proposal;
