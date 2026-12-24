/** Wording of Settings and of the top bar's buttons and titles (area E), English as in the drawing. */
export const S = {
	notSaved: 'Not saved. Please try again.',
	search: 'Search',
	clear: 'Clear',
	nothingFound: 'Nothing found',
	pageFailed: (reason: string) => `This page could not be opened: ${reason}`,
	silent: 'Silent',
	openMates: 'OpenMates',
	own: 'What I may do on my own',
	others: 'All other settings',
	cards: {
		ai: { title: 'AI', auto: 'Models are chosen for you', own: 'You chose the models' },
		look: { title: 'Look', auto: 'Follows your device', light: 'Always light', dark: 'Always dark' }
	},
	look: {
		auto: 'Auto',
		light: 'Light',
		dark: 'Dark',
		now: 'Now',
		font: 'Font',
		moreFonts: (n: number) => `${n} more fonts`,
		language: 'Language',
		likeDevice: 'Like your device'
	},
	ai: {
		heading: 'Which model answers',
		simple: 'Simple',
		simpleNote: 'Quick questions',
		complex: 'Complex',
		complexNote: 'Research, code, plans',
		most: 'Most demanding',
		mostNote: 'When you ask for it',
		auto: 'Auto',
		eu: 'Prefer servers in the EU',
		euNote: 'If there is a choice',
		followUp: 'Follow-up suggestions',
		followUpNote: 'Under each answer',
		recommend: 'Recommendations',
		recommendNote: 'Apps and features that could help'
	},
	topBar: {
		views: 'Views',
		back: 'Back',
		backTo: (place: string) => `Back to ${place}`,
		timeline: 'Timeline',
		months: 'Your months',
		project: 'Project',
		task: 'Task',
		workflow: 'Workflow',
		own: 'On its own',
		openOwn: 'What it may do on its own',
		settings: 'Settings'
	}
} as const;
