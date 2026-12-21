import type { UiProposal } from '../types';

const proposal: UiProposal = {
	title: 'Live Activities for running chats',
	summary: 'Review how parent chats show progress on iPhone and Apple Watch, including what happens when a chat starts on another device.',
	reuses: ['OpenMates mate artwork and design tokens', 'Existing Apple push deep-link route'],
	before: null,
	after: { component: 'ui-proposals/chat-live-activities/After' },
	width: 420,
	height: 1020
};

export default proposal;
