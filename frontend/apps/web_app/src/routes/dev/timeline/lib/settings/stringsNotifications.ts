/** Wording of the Settings page Notifications, English as in the drawing. */
export const N = {
	title: 'Notifications',
	silent: 'Silent',
	silentNote: 'No sounds at all, on this device',
	chats: 'When I need you or finish',
	chatsNote: 'On this device and by email',
	save: 'Reminder to save your data',
	every: (days: number) => `Every ${days} days`,
	on: 'On',
	off: 'Off',
	blocked: 'Blocked by the browser'
} as const;
