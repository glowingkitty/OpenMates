import type { UiProposal } from '../types';

/** A repair of the password page of a shared link on a phone (TASK-2753). */
const proposal: UiProposal = {
	title: 'Password page of a shared link: fits a phone, and its button can be seen',
	summary:
		'Left: today, the box and the password field run out of the screen on the right, and the button is white on white until it is touched. Right: everything stays inside the screen and the button has the blue of the app. The page of a single shared answer gets the same repair. The check of the password does not change.',
	reuses: ['The password page itself (routes/share/chat and routes/share/embed); no new parts'],
	before: { component: 'ui-proposals/share-password-page/After', variant: 'current' },
	after: { component: 'ui-proposals/share-password-page/After', variant: 'proposed' },
	width: 380,
	height: 740
};

export default proposal;
