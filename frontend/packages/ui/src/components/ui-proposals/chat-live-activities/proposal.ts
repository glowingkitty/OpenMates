import type { UiProposal } from '../types';

const proposal: UiProposal = {
	title: 'Live Activity for running chats',
	summary: 'One activity lists running parent chats, with the ones waiting for you at the top.',
	reuses: ['Chat sidebar entry and category icon', 'Message composer’s circular buttons and Stop icon, plus the OpenMates eye icon', 'Existing Apple push deep-link route'],
	before: null,
	after: { component: 'ui-proposals/chat-live-activities/After' },
	width: 420,
	height: 1020
};

export default proposal;
