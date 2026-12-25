/** Invented notices and chats for the timeline-notifications preview; none of it is product text. */
import { notificationStore } from '@repo/ui';
import type { TimelineCard } from '../../timeline/lib/core/types';
import { input, showToast } from '../../timeline/lib/input/inputState.svelte';

const scene = (sky: string, hill: string, sun: string): string =>
	`data:image/svg+xml,${encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="${sky}"/><circle cx="235" cy="70" r="32" fill="${sun}"/><path d="M0 160Q80 90 170 145T320 120V200H0z" fill="${hill}"/></svg>`
	)}`;

const chat = (id: string, title: string, url: string, icon: string, category: string): TimelineCard => ({
	id,
	source: 'chat',
	state: 'done',
	title,
	chatId: id,
	time: 0,
	picture: { kind: 'image', url },
	project: { id: `project-${id}`, name: title, icon, category }
});

export const CARDS: TimelineCard[] = [
	{
		...chat('sample-bakery', 'Bakery website', scene('#f6d9b8', '#b5713c', '#fff3dc'), 'croissant', 'cooking_food'),
		state: 'needs_you',
		question: { heading: 'Which direction should I continue with?', text: '', choices: [] }
	},
	{
		...chat('sample-app', 'App start', scene('#cfe0ff', '#4867cd', '#ffffff'), 'smartphone', 'software_development'),
		result: { kind: 'app', embedId: 'sample-app-embed' }
	},
	chat('sample-lamp', 'Kitchen lamp above the long oak table', scene('#dfeee2', '#4b8a63', '#ffe9a8'), 'lamp', 'design')
];

const log = (what: string) => (): void => {
	document.body.dataset.did = what;
};

/** A message leaves its field, as input/send.ts reports it: on its way, then out or not. */
function sends(notSent: string | null): void {
	input.notSent = null;
	input.onTheWay = ['sample'];
	setTimeout(() => {
		input.notSent = notSent;
		input.onTheWay = [];
		log(notSent === null ? 'sent' : 'not sent')();
	}, 100);
}

export const SAMPLES: Record<string, () => void> = {
	ask: () => void notificationStore.addNotificationWithOptions('chat_message', { message: 'New answer', chatId: 'sample-bakery', chatTitle: 'Bakery website', duration: 0 }),
	done: () => void notificationStore.addNotificationWithOptions('chat_message', { message: 'Done. It opens again after updates.', chatId: 'sample-app', chatTitle: 'App start', duration: 0 }),
	long: () => void notificationStore.addNotificationWithOptions('chat_message', { message: 'I compared six lamps by width, height and light, and two of them fit above the table without glare.', chatId: 'sample-lamp', chatTitle: 'Kitchen lamp', duration: 0 }),
	ok: () => void notificationStore.success('Saved', 0),
	off: () => void notificationStore.connection('Trying again.'),
	err: () => void notificationStore.addNotificationWithOptions('error', { title: 'Not sent', message: 'Your message is still here.', duration: 0, actionLabel: 'Try again', onAction: log('retry') }),
	upd: () => void notificationStore.addNotificationWithOptions('software_update', { title: 'New version', message: 'Takes a few seconds.', duration: 0, actionLabel: 'Update', onAction: log('update') }),
	key: () => void notificationStore.addNotificationWithOptions('backup_reminder', { title: 'Save your recovery key', message: 'So you never lose your chats.', duration: 0, actionLabel: 'Save', onAction: log('save') }),
	out: () => void notificationStore.addNotificationWithOptions('auto_logout', { title: 'You will be logged out', message: 'In one minute, to protect your chats.', duration: 60000, actionLabel: 'Stay', onAction: log('stay') }),
	two: () => void notificationStore.addNotificationWithOptions('info', { title: 'Send an error report?', message: 'It helps to find out what went wrong.', duration: 0, actionLabel: 'Send', onAction: log('send'), secondaryActionLabel: 'No, thanks', onSecondaryAction: log('no') }),
	consent: () =>
		void notificationStore.addNotificationWithOptions('info', {
			title: 'Before your first call',
			message: 'Your voice is sent to the speech provider while the call runs. The words are written into this chat. Nothing is recorded as sound, and you can end the call at any time.',
			messageLink: { href: 'https://example.org/privacy', label: 'Privacy policy' },
			duration: 0,
			dismissible: false,
			keepOnAction: true,
			dedupeKey: 'voice-call-sample',
			actionLabel: 'Agree and call',
			onAction: log('agree'),
			secondaryActionLabel: 'Cancel',
			onSecondaryAction: log('cancel')
		}),
	busy: () => void notificationStore.addNotificationWithOptions('info', { title: 'Import running', message: 'Your chats arrive one by one.', duration: 0, dismissible: false, isProcessing: true }),
	takenBack: () => notificationStore.removeNotification(notificationStore.error('Not sent')),
	sent: () => sends(null),
	sentNot: () => sends(''),
	toast: () => showToast('Sent to the chat'),
	toastErr: () => showToast('Not sent. Try again', true)
};
