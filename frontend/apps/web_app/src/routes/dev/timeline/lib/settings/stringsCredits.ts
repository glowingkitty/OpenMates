/** Wording of the Settings page Credits and its card, English as in the drawing. */
export const C = {
	title: 'Credits',
	card: (n: number) => `${n.toLocaleString('en')} left`,
	left: 'credits left',
	buy: 'Buy credits',
	week: 'This week',
	nothing: 'Nothing used this week.',
	failed: 'What you used this week could not be loaded.',
	again: 'Try again',
	usage: 'All usage',
	usageNote: 'By chat and app',
	topUp: 'Top up by itself',
	on: 'On',
	off: 'Off',
	payment: 'Payment',
	invoices: 'Invoices',
	address: 'Billing address',
	giftCards: 'Gift cards',
	invite: 'Invite a friend'
} as const;
