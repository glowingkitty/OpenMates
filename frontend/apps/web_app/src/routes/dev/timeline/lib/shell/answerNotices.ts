/**
 * No notice says "there is an answer" about a chat the person is looking at: its card is visible
 * on the timeline, or it is open. Only that notice: faults, credits, privacy and calls are other
 * kinds, and a chat that asks the person, a reminder, or a message of a workflow or webhook uses
 * the same kind but is news of its own. When in doubt the notice is shown.
 */
import { get } from 'svelte/store';
import { chatSyncService } from '@openmates/ui/src/services/chatSyncService';
import { notificationStore, type Notification } from '@openmates/ui/src/stores/notificationStore';
import { conversation } from '../conversation/api.svelte';
import { nav } from '../core/nav.svelte';
import { cardById } from '../data/cards.svelte';

const KEY = 'timeline-answer-in-view';
/** What the app says about a chat right before it raises a notice that is no answer. */
const OTHER_NEWS: ReadonlySet<unknown> = new Set([
	'awaiting_user_input',
	'reminder_system_message_added',
	'webhook_system_message_added',
	'workflow_chat_delivery'
]);
/** Such a notice follows within this time. */
const FOLLOWS_MS = 10_000;
/** While a notice about a chat is up, its chat can come into view by scrolling, another page or a glide. */
const LOOK_AGAIN_MS = 300;
/** The deck of notices itself (notifications/NoticeDeck). */
const NOTICES = '.nst';

/** The chat fills the screen, or it is the conversation while that is pulled up or a call runs. */
function isOpen(chatId: string, conversationChat: string | null): boolean {
	if (nav.open?.kind === 'card' && (nav.open.id === chatId || cardById(nav.open.id)?.chatId === chatId)) return true;
	return (nav.inCall || nav.drawer) && conversationChat === chatId;
}

/** The middle of the chat's card can be seen; a notice itself does not count as cover. */
function onTimeline(chatId: string): boolean {
	if (nav.open || nav.view !== 'timeline') return false;
	for (const card of document.querySelectorAll('[data-testid="tl-card"][data-card-id]')) {
		const id = card.getAttribute('data-card-id') ?? '';
		if (id !== chatId && cardById(id)?.chatId !== chatId) continue;
		const box = card.getBoundingClientRect();
		const top = document
			.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2)
			.find((el) => !el.closest(NOTICES));
		if (top && card.contains(top)) return true;
	}
	return false;
}

export const inView = (chatId: string, conversationChat = conversation.chatId): boolean => isOpen(chatId, conversationChat) || onTimeline(chatId);

const asks = (chatId: string): boolean => cardById(chatId)?.state === 'needs_you';

export function watchAnswerNotices(seen: (chatId: string) => boolean = inView, asking: (chatId: string) => boolean = asks): () => void {
	/** Chats with other news, until when their next notice counts as that. */
	const news = new Map<string, number>();
	/** Notices that are no answers. */
	const others = new Set<string>();
	/** Notices that have been here before: they leave with their usual movement. */
	const known = new Set<string>();
	let working = false;
	let again: ReturnType<typeof setInterval> | undefined;

	const heard = (event: Event): void => {
		const { chat_id, type } = (event as CustomEvent<{ chat_id?: string; type?: string }>).detail ?? {};
		if (chat_id && OTHER_NEWS.has(type)) news.set(chat_id, Date.now() + FOLLOWS_MS);
	};

	/** Never drawn and without sound: it goes in the same step in which it came. */
	function drop(notice: Notification): void {
		const sound = notificationStore.muteSoundFor([notice.message]);
		// The store decides about the sound right after its subscribers have run.
		queueMicrotask(sound);
		// Naming the notice is the store's way to remove it at once.
		const { id, type, ...rest } = notice;
		if (notificationStore.addNotificationWithOptions(type, { ...rest, dedupeKey: KEY }) !== id) notificationStore.removeNotification(id);
		notificationStore.removeNotificationsByDedupeKey(KEY);
	}

	function look(): void {
		if (working) return;
		working = true;
		try {
			// The store's present state: a subscriber can be called with one that has already been replaced.
			const all = get(notificationStore).notifications;
			for (const notice of all) {
				if (notice.type !== 'chat_message' || !notice.chatId || notice.isExiting) continue;
				const isNew = !known.has(notice.id);
				known.add(notice.id);
				if (isNew && (news.get(notice.chatId) ?? 0) > Date.now()) {
					news.delete(notice.chatId);
					others.add(notice.id);
				}
				if (others.has(notice.id) || asking(notice.chatId) || !seen(notice.chatId)) continue;
				if (isNew) drop(notice);
				// A reply being written in a notice is not taken away.
				else if (!globalThis.document?.activeElement?.closest(NOTICES)) notificationStore.removeNotification(notice.id);
			}
			const there = new Set(all.map((n) => n.id));
			for (const id of known) {
				if (there.has(id)) continue;
				known.delete(id);
				others.delete(id);
			}
			const open = get(notificationStore).notifications.some((n) => n.type === 'chat_message' && n.chatId && !n.isExiting);
			if (open) again ??= setInterval(look, LOOK_AGAIN_MS);
			else {
				clearInterval(again);
				again = undefined;
			}
		} finally {
			working = false;
		}
	}

	chatSyncService.addEventListener('chatUpdated', heard);
	const unsubscribe = notificationStore.subscribe(look);
	return () => {
		unsubscribe();
		clearInterval(again);
		chatSyncService.removeEventListener('chatUpdated', heard);
	};
}
