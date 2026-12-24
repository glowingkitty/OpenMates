/** Wording of the Projects views (area E), English as in the prototype. */
export const S = {
	needsYou: 'Needs you',
	running: (n: number) => `${n} running`,
	quiet: 'Quiet',
	latestFiles: 'Latest files',
	allFiles: 'All files',
	chats: 'Chats',
	goodToKnow: 'Good to know',
	notInFolder: 'Not in a folder',
	files: (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`,
	emptyFolder: 'This folder is empty',
	noProjects: 'No projects yet',
	loading: 'Loading your projects…',
	untitledChat: 'Untitled chat',
	noFiles: 'No files yet',
	noChats: 'No chats yet',
	unknownProject: 'This project is not available on this device'
} as const;
