import type { UiProposal } from '../types';

/** Owner requirement 19 Dec (TASK-3650): chat text at once, embeds fade in later, nothing pops in. */
const proposal: UiProposal = {
	title: 'Embed previews load without pop-in: final-size placeholder, then fade in',
	summary:
		'Left: today, an opened chat shows its text with an empty gap; the card then appears and pushes the text below it down. Right: a placeholder with exactly the final card size and layout shows at once: white card surface (dark surface in dark mode), app icon corner top-left, title and subtitle lines beside it, content lines below, shimmer on the lines only. The card fades in over it in the same place, so no text moves. The loaded code card also starts its code right under the header and fades out at the bottom instead of cutting the last line. Same for inline groups and mobile. Both sides replay the open every few seconds. Variants: proposedGroup, proposedMobile, placeholderOnly.',
	reuses: [
		'embeds/UnifiedEmbedPreview (card size, radius, colour, shadow)',
		'embeds/BasicInfosBar (result identity header layout and its processing shimmer)',
		'public-site results/EmbedPreviewCorner (app icon corner box)',
		'embeds/code/CodeEmbedPreview (the real card that fades in)'
	],
	before: { component: 'ui-proposals/embed-loading-placeholder/After', variant: 'current' },
	after: { component: 'ui-proposals/embed-loading-placeholder/After', variant: 'proposed' },
	width: 520,
	height: 520
};

export default proposal;
