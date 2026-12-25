/**
 * What is in the deck, newest first: the app's notices, the short lines of the timeline
 * (`showToast`) and the question whether push messages may be sent. The last two never enter
 * the app's store, so they make no sound and are not grouped there.
 */
import { SvelteSet } from 'svelte/reactivity';
import { get } from 'svelte/store';
import {
	authStore,
	notificationStore,
	pushNotificationService,
	pushNotificationStore,
	shouldShowPushBanner,
	updateProfile
} from '@repo/ui';
import type { Notification } from '@openmates/ui/src/stores/notificationStore';
import { input } from '../input/inputState.svelte';

export interface Entry {
	from: 'app' | 'toast' | 'push';
	notice: Notification;
}

const PUSH_ID = 'push-permission';

/** When each one was first seen, so all three sources share one order. */
const order = new Map<string, number>();
let seen = 0;
function place(id: string): number {
	let at = order.get(id);
	if (at === undefined) order.set(id, (at = ++seen));
	return at;
}

const toastIds = new WeakMap<object, string>();
let toasts = 0;
function toastEntry(): Entry[] {
	const toast = input.toast;
	if (!toast) return [];
	let id = toastIds.get(toast);
	if (!id) toastIds.set(toast, (id = `toast-${++toasts}`));
	return [{ from: 'toast', notice: { id, type: toast.error ? 'error' : 'success', message: toast.text } }];
}

const push = $state({ open: false, asking: false });

/** Asks once whether push messages may be sent, where the device can and nobody has answered. */
export function offerPush(): void {
	if (push.open || !get(shouldShowPushBanner)) return;
	push.open = true;
	pushNotificationStore.markBannerShown();
	if (get(authStore).isAuthenticated) updateProfile({ push_notification_banner_shown: true });
}

async function askForPush(): Promise<void> {
	push.asking = true;
	try {
		const { granted, permission } = await pushNotificationService.requestPermission();
		// Closing the system's question without an answer leaves ours standing.
		if (granted || permission === 'denied') push.open = false;
	} finally {
		push.asking = false;
	}
}

function closePush(): void {
	push.open = false;
	pushNotificationStore.dismissBannerForSession();
}

function pushEntry(t: (key: string) => string): Entry[] {
	if (!push.open) return [];
	return [
		{
			from: 'push',
			notice: {
				id: PUSH_ID,
				type: 'info',
				title: t('notifications.push.banner_title'),
				message: t('notifications.push.banner_subtitle'),
				actionLabel: t(push.asking ? 'notifications.push.requesting' : 'notifications.push.enable_btn'),
				onAction: () => void askForPush(),
				actionsDisabled: push.asking,
				keepOnAction: true,
				secondaryActionLabel: t('notifications.push.not_yet_btn'),
				onSecondaryAction: closePush
			}
		}
	];
}

export function entriesOf(app: Notification[], t: (key: string) => string): Entry[] {
	const all = [...app.map((notice): Entry => ({ from: 'app', notice })), ...pushEntry(t), ...toastEntry()];
	for (const e of all) place(e.notice.id);
	return all.sort((a, b) => place(b.notice.id) - place(a.notice.id));
}

export function dismiss({ from, notice }: Entry): void {
	if (from === 'app') notificationStore.removeNotification(notice.id);
	else if (from === 'push') closePush();
	else if (input.toast && toastIds.get(input.toast) === notice.id) input.toast = null;
}

/** Notices whose time no longer runs, because the person has turned to them. */
const kept = new SvelteSet<string>();
export const timeRuns = (n: Notification): boolean => Boolean(n.duration) && !kept.has(n.id);
export function keep({ from, notice }: Entry): void {
	if (from !== 'app' || !notice.duration || kept.has(notice.id)) return;
	kept.add(notice.id);
	notificationStore.cancelAutoDismiss(notice.id);
}

