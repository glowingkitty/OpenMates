/**
 * Wording of the notices that the deck itself adds. Titles, lines and button labels come from
 * whoever raises a notice, and chat texts from what was decrypted on this device.
 */
export const S = {
	dismiss: 'Dismiss',
	reply: 'Reply',
	answer: 'Answer',
	working: 'In progress',
	offline: 'No connection. I keep trying.',
	waiting: (n: number): string => `${n} notifications`
} as const;
