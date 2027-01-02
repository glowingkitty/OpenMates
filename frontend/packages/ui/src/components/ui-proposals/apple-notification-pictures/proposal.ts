import type { UiProposal } from '../types';

const proposal: UiProposal = {
	title: 'Apple notifications show the picture of the answer',
	summary: 'The list gets a small square with the most important thing. Held down, the notification shows the whole picture, a short answer and the reply field. A question with choices gets one button per choice plus Reply.',
	reuses: ['Card pictures of the timeline', 'Existing notification reply field and Send action'],
	before: null,
	after: { component: 'ui-proposals/apple-notification-pictures/After' },
	width: 1000,
	height: 1900
};

export default proposal;
