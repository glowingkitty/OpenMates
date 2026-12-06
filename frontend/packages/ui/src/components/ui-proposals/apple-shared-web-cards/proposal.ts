import type { UiProposal } from '../types';
import appleBefore from './apple-native-cards.png';
import appleAfter from './apple-web-cards.png';

/**
 * Apple app message cards drawn by the web's own card components (TASK-3810).
 * Web does not change: both sides are the existing web message. The Apple
 * screenshots show the same replies on the iPad simulator, first with today's
 * native Swift cards, then with the web components in the shared renderer.
 */
/** The web diff card of the same edit the Apple screenshots show: web draws it the same before and after. */
const webReply = { component: 'embeds/code/CodeEmbedPreview', variant: 'diffCard' };

const proposal: UiProposal = {
	title: 'Apple: message cards drawn by the web card components',
	summary:
		'Web is unchanged. On Apple, code, diff, Project file, search, event and focus-mode cards stop being Swift copies and become the web components themselves, shown inside the native message bubble (left Apple image: today, right: proposed). While a card renders, a grey box of its final height holds its place. More than five Project files show as web\'s code-card row (the separate folder card is removed). Notes: the test run has no image network, so the large website preview shows an empty image area on both renderers; the focus pill title is cut at 300pt by web\'s own layout. The web fullscreen stays off on Apple until a separate approval.',
	reuses: ['ReadOnlyMessage', 'embeds/UnifiedEmbedPreview', 'embeds/code/CodeEmbedPreview'],
	before: webReply,
	after: webReply,
	height: 520,
	apple: { before: appleBefore, after: appleAfter }
};

export default proposal;
