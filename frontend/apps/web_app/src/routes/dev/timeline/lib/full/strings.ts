/** Words of the full screen frame (prototype texts). */
export const S = {
	back: 'Back',
	more: 'More',
	save: 'Save',
	previous: 'Previous',
	next: 'Next',
	closeMenu: 'Close the menu',
	report: 'Report a problem',
	openWebsite: 'Open the website',
	pagesFound: (n: number, by: string): string => `${n} ${n === 1 ? 'page' : 'pages'}${by ? `, found with ${by}` : ''}`,
	openWikipedia: 'Open in Wikipedia',
	signInFirst: 'Sign in first',
	pen: 'Mark or draw',
	markWords: 'Mark words',
	undo: 'Undo',
	penDone: 'Done',
	talk: 'Talk about this',
	showAgain: 'Show it large',
	letGo: 'Stop talking about this',
	marksFailed: 'Your marks could not be added to the message',
	nothingHere: 'Nothing to do here'
} as const;
