import type { UiProposal } from '../types';

/** Owner order 31 Dec: chats answered by Claude Code or Codex look like every other chat. */
const proposal: UiProposal = {
	title: 'Claude Code and Codex on your own computer: choose, allow, stop',
	summary:
		'The list "Choose a model" gets a first group "On your computer" with the agents of a connected folder. It only appears when such a computer is connected and the feature is switched on. The chat itself looks like every other chat; new in it are the permission question, a line when the limit is reached or the computer is away, and "Stop" while the agent works.',
	reuses: [
		'timeline model list (rows, headings, sizes)',
		'E2bUploadConsentRequest (look of the permission question)',
		'the line "Not sent yet" of the opened chat (look of the notices)',
		'the normal step line, bubbles and model name under the answer'
	],
	before: { component: 'ui-proposals/agent-on-your-computer/After', variant: 'before' },
	after: { component: 'ui-proposals/agent-on-your-computer/After' },
	width: 860,
	height: 900
};

export default proposal;
