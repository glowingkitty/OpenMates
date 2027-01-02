/** The words of the "hide private details" parts of the docs, in one place. */
export const S = {
	title: 'Try it: type a private detail',
	field: 'Your message',
	startText: 'My number is 0151 2345678, call me tomorrow',
	leaves: 'This leaves your device',
	nothingSent: 'Nothing you type here is sent.',
	canMiss: 'It can miss something. You see each find first.',
	nothingFound: 'Nothing private found in this text.',
	kindsTitle: 'What it looks for',
	kinds: {
		names: 'Names',
		emails: 'Emails',
		phones: 'Phones',
		addresses: 'Addresses',
		cards: 'Cards',
		keys: 'Keys',
		ids: 'IDs',
		banks: 'Banks'
	},
	foundMark: 'private detail',
	placeholderMark: 'placeholder'
} as const;
