/**
 * What the current app's stack does besides drawing, and this one has to do in its place: play
 * the event sounds (without the app's one-time hint about them, which does not belong here) and let
 * a browser test add notices. The test entrance opens only with the marker such a run sets.
 */
import { notificationStore } from '@repo/ui';
import type { Notification } from '@openmates/ui/src/stores/notificationStore';
import { installEventSounds } from '@openmates/ui/src/services/eventSounds';

const TEST_MARKER = 'openmates_e2e_log_forwarding';
const TEST_READY = 'openmates_e2e_notification_stack_ready';
const TEST_EVENT = 'openmates:e2e:add-notifications';
const TEST_MAX = 3;

type TestNotice = Partial<
	Pick<
		Notification,
		'type' | 'title' | 'message' | 'duration' | 'dismissible' | 'isProcessing' | 'dedupeKey' | 'actionLabel' | 'chatId' | 'chatTitle'
	>
> & { actionEventName?: string };

export function playSounds(): void {
	installEventSounds(() => undefined);
}

function add(e: Event): void {
	const notices = (e as CustomEvent<{ notifications?: TestNotice[] }>).detail?.notifications;
	if (!Array.isArray(notices)) {
		console.warn('[timeline] ignoring a malformed test notice');
		return;
	}
	for (const { type, message, actionEventName, actionLabel, ...rest } of notices.slice(0, TEST_MAX)) {
		if (!message) continue;
		notificationStore.addNotificationWithOptions(type ?? 'info', {
			...rest,
			message,
			duration: rest.duration ?? 0,
			actionLabel: actionEventName ? actionLabel : undefined,
			onAction: actionEventName ? () => window.dispatchEvent(new CustomEvent(actionEventName)) : undefined
		});
	}
}

export function acceptTestNotices(): (() => void) | undefined {
	if (!sessionStorage.getItem(TEST_MARKER)) return undefined;
	window.addEventListener(TEST_EVENT, add);
	sessionStorage.setItem(TEST_READY, 'true');
	return () => {
		window.removeEventListener(TEST_EVENT, add);
		sessionStorage.removeItem(TEST_READY);
	};
}
