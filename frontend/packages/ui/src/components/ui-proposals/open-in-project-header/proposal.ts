import type { UiProposal } from '../types';

/** Owner review 6 Dec (receipt ad308c800f611f0c), item 3: "Open in Project" moves into the fullscreen header. */
const proposal: UiProposal = {
	title: 'Code fullscreen: "Open in Project" as a round header button',
	summary:
		'The grey floating "Open in Project" button is gone. A round button with the Projects icon sits beside More and Close, in the existing header button style; on narrow screens it is "Open in Project" in the More menu. The first code line now sits right below the header. Check narrow with ?width=390.',
	reuses: ['embeds/code/CodeEmbedFullscreen', 'embeds/EmbedTopBar', 'HeaderActionMenu'],
	before: { component: 'embeds/code/CodeEmbedFullscreen', variant: 'chatProjectFile' },
	after: { component: 'ui-proposals/open-in-project-header/AfterFullscreen', variant: 'chatProjectFile' },
	width: 900,
	height: 560
};

export default proposal;
