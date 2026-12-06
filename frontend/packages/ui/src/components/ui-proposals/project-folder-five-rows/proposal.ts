import type { UiProposal } from '../types';

/** Owner review 6 Dec: the approved folder tile shows 5 entries instead of 3, filling its empty lower half. */
const proposal: UiProposal = {
	title: 'Projects folder tile: 5 entries instead of 3',
	summary:
		'The approved folder tile ("Workout log, 7 files") lists 5 files and folders before "+ N more" instead of 3, so the card uses its empty space. Shared component: the Projects workspace tiles change the same way.',
	reuses: ['projects/ProjectFolderPreview', 'embeds/UnifiedEmbedPreview'],
	before: { component: 'projects/ProjectFolderPreview', variant: 'chatReplyProposal' },
	after: { component: 'ui-proposals/project-folder-five-rows/After', variant: 'chatReplyProposal' },
	height: 420
};

export default proposal;
