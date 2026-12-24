/** Wording of the Settings pages You, Memories, Apps and Together, English as in the drawing. */
export const A = {
	you: {
		title: 'You',
		line: 'Name, sign in, your data',
		picture: 'Change picture',
		username: 'Username',
		email: 'Email',
		timeZone: 'Time zone',
		interests: 'Interests',
		signIn: 'Signing in',
		passkeys: 'Passkeys',
		passwordRow: 'Password',
		twoFactor: 'Two-factor sign in',
		recoveryKey: 'Recovery key',
		sessions: 'Sessions',
		isSet: 'Set',
		notSet: 'Not set',
		on: 'On',
		off: 'Off',
		saved: 'Saved',
		notSaved: 'Not saved',
		data: 'Your data',
		chats: 'Chats',
		storage: 'Storage',
		export: 'Export',
		import: 'Import',
		delete: 'Delete account',
		notHere: 'Your account cannot be changed in this session.'
	},
	memories: {
		title: 'Memories',
		heading: 'What I know about you',
		things: (n: number) => (n === 1 ? '1 thing I know' : `${n} things I know`),
		count: (n: number) => (n === 1 ? '1 memory' : `${n} memories`),
		other: 'More',
		none: 'Nothing yet. What you save as a memory stands here.',
		failed: 'Your memories could not be loaded.',
		again: 'Try again',
		add: 'New memory',
		all: 'All memories',
		notHere: 'Memories are not available in this session.'
	},
	apps: {
		title: 'Apps',
		count: (n: number) => (n === 1 ? '1 app' : `${n} apps`),
		accounts: 'Connected accounts',
		all: 'All apps'
	},
	together: { title: 'Together', teams: 'Teams', projects: 'Projects', mates: 'Mates', shared: 'Shared' }
} as const;
