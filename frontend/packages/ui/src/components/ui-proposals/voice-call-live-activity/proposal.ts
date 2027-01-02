import type { UiProposal } from '../types';

const proposal: UiProposal = {
	title: 'Live Activity during a voice call',
	summary: 'While a call runs, the Lock Screen and Dynamic Island show the chat, the call duration, and mute and hang-up buttons.',
	reuses: ['Voice call strip: gradient, round mute and hang-up buttons, timer', 'Chat sidebar entry: category icon and title', 'Existing native call Live Activity (timer, hang-up intent)'],
	before: { component: 'ui-proposals/voice-call-live-activity/Before' },
	after: { component: 'ui-proposals/voice-call-live-activity/After' },
	width: 420,
	height: 900
};

export default proposal;
