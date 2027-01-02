/** Wording of the AI page's groups "In calls" and "With your own subscription" and their pages, English as in the drawing. */
export const G = {
	calls: {
		title: 'In calls',
		note: 'Talks to you and hands over bigger tasks',
		heading: 'Who talks to you',
		haikuNote: 'As fast, a little less exact',
		text: 'Only models that passed our call tests are listed here. Code, emails and research still go to a larger model in a normal chat.'
	},
	own: {
		heading: 'With your own subscription',
		title: 'Your subscription',
		claude: 'Claude Code',
		codex: 'Codex',
		coming: 'Coming',
		looking: 'Looking for your computer',
		failed: 'Your computers could not be read.',
		none: 'Not connected',
		ready: (computer: string) => `Ready on ${computer}`,
		on: (computer: string) => `On ${computer}`,
		signIn: (computer: string) => `Sign in again on ${computer}`,
		computers: (n: number) => `On ${n} computers`
	},
	computer: {
		heading: (computer: string) => `On your ${computer}`,
		connected: 'Connected',
		signedIn: 'Signed in there',
		signedInNote: 'OpenMates never sees your sign-in',
		signedOut: 'Not signed in there',
		signedOutNote: 'Sign in with Claude Code on that computer',
		folder: 'Folder',
		folderNote: 'Nothing else is visible',
		how: 'How it works there',
		asks: 'Asks before each command',
		asksNote: 'Always on',
		plan: 'Uses your Claude plan',
		planNote: 'No OpenMates credits',
		disconnect: 'Disconnect this computer',
		disconnecting: 'Disconnecting',
		failed: 'This computer could not be disconnected. Please try again.'
	},
	steps: {
		heading: 'Use your own Claude plan',
		install: 'Install Claude Code on your computer and sign in there.',
		start: 'Open your project folder in the terminal and start:',
		command: 'openmates remote-access --enable-agents',
		copy: 'Copy the command',
		copied: 'Copied',
		done: 'Done. It appears here and in the model menu of every chat.',
		text: 'The answers come from your computer, so it has to be on. Your sign-in stays there.'
	}
} as const;
