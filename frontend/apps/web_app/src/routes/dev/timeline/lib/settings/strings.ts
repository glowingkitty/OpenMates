/** Wording of Settings and of the top bar's buttons and titles (area E), English as in the drawing. */
export const S = {
	notSaved: 'Not saved. Please try again.',
	search: 'Search',
	clear: 'Clear',
	nothingFound: 'Nothing found',
	pageFailed: (reason: string) => `This page could not be opened: ${reason}`,
	silent: 'Silent',
	learning: 'Learning',
	incognito: 'Incognito',
	credits: (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'credit' : 'credits'}`,
	openMates: 'OpenMates',
	rows: {
		notifications: 'Notifications',
		prices: 'Prices',
		newsletter: 'Newsletter',
		support: 'Support OpenMates',
		developers: 'Developers',
		developersNote: 'API keys, webhooks',
		report: 'Report a problem'
	},
	admins: { title: 'Only for admins', server: 'Server', logs: 'Logs' },
	footer: { meet: 'Meet', follow: 'Follow', legal: 'Legal', imprint: 'Imprint', privacy: 'Privacy', terms: 'Terms' },
	pageNotHere: 'This page is not available for you.',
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
		settings: 'Settings'
	}
} as const;
