/**
 * Wording of the conversation drawer (English only, as in the prototype; other languages
 * come with the move into the product, see CONTRACT.md decision 2).
 */
export const S = {
	region: 'Conversation',
	open: 'Show the conversation',
	close: 'Close the conversation',
	inThisAnswer: 'In this answer',
	sayAgain: 'Say it again',
	stop: 'Stop',
	switchedTo: (name: string) => `Switched to ${name}`,
	backToAll: 'Back to all projects',
	needsInput: 'Needs your input',
	done: 'Done',
	running: 'Running',
	started: 'Started',
	changed: 'Changed',
	talkedAbout: 'Talked about',
	today: (time: string) => `Today, ${time}`,
	yesterday: (time: string) => `Yesterday, ${time}`,
	onDay: (date: string, time: string) => `${date}, ${time}`,
	callNow: 'Call, now',
	callAt: (time: string) => `Call at ${time}`,
	callOneMinute: (time: string) => `Call at ${time}, 1 minute`,
	callMinutes: (time: string, minutes: number) => `Call at ${time}, ${minutes} minutes`,
	empty: 'Say or type something. Everything you and OpenMates say is kept here.',
	consentQuestion: 'May I know which chats you have, and write in them when you ask me to?',
	consentNote: 'Only in this conversation. You can switch it off any time.',
	consentYes: 'Yes',
	consentNo: 'No',
	consentReadFailed: 'Your earlier answer could not be read. Nothing was changed.',
	storageFailed: 'This device could not keep the conversation. Check the browser storage.',
	readFailed: 'The conversation could not be read on this device.',
	consentFailed: 'Your answer was not saved. Check the connection and try again.',
	sendFailed: 'Not sent. Check the connection and try again.'
} as const;
