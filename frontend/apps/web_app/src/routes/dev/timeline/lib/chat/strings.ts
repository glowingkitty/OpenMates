/** Words of the card's chat (prototype texts, English like the prototype). */
export const S = {
	showResult: 'Show the result',
	openPicture: 'Open the picture',
	pictureFailed: 'This picture could not be loaded',
	loadFailed: 'Could not load this chat',
	retry: 'Try again',
	empty: 'No messages in this chat yet',
	loading: 'Loading the messages',
	working: 'Working on it',
	doneMeans: 'Done means',
	helper: '1 helper chat',
	helpers: (n: number): string => `${n} helper chats`,
	helperUntitled: 'Helper chat',
	copy: 'Copy',
	copied: 'Copied',
	copyFailed: 'Could not copy',
	share: 'Share this chat',
	badAnswer: 'Bad answer',
	badAnswerReport: 'Bad response quality',
	bookmark: 'Bookmark',
	removeBookmark: 'Remove bookmark',
	bookmarkFailed: 'Could not save the bookmark'
} as const;
