/** Wording of the Settings page Privacy, English as in the drawing. */
export const P = {
	title: 'Privacy',
	hidden: 'Names stay on your device',
	shown: 'Personal data is not hidden',
	youWrite: 'You write',
	aiReads: 'The AI reads',
	/** Shows how hiding works; `[words|label]` is what gets hidden. Not the person's data. */
	example: 'Dear [Lea|NAME], I moved to [12 Canal Street|ADDRESS].',
	hide: 'Hide personal data',
	hideNote: 'Replaced on your device, before it is sent',
	kinds: { name: 'Names', address: 'Addresses', birthday: 'Birthdays', custom: 'My own words' },
	deleting: 'Delete by itself',
	chats: 'Chats',
	never: 'Never',
	after: (days: number) => `After ${days} days`,
	location: 'Location',
	rough: 'Only my rough area',
	roughNote: 'The AI gets a place near you, not the exact one',
	help: 'Help to fix problems',
	logs: 'Share debug logs',
	policy: 'Privacy policy'
} as const;
