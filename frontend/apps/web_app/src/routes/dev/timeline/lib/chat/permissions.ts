/**
 * Questions that only the user may answer: may a memory be used, may a connected account be used, may
 * code go to the cloud computer. The app's services raise them; the main page of the current app started
 * the two listeners that take them in, and nobody did here. This starts them, readies the core for the
 * question about code, tells when such a question waits in a chat that is not open, and lets "View" on
 * that notice open the chat (the app's notice only changes the address, which nothing here follows).
 *
 * Nothing in here answers a question. Without a press nothing is sent, so silence is never a yes.
 */
import { activeChatStore, chatSyncService, notificationStore, webSocketService } from '@repo/ui';
import { formatDisplayName, getAppGradient } from '@openmates/ui/src/services/chatSyncServiceHandlersAppSettings';
import {
	appSettingsMemoriesPermissionStore,
	initPermissionDialogListener
} from '@openmates/ui/src/stores/appSettingsMemoriesPermissionStore';
import {
	connectedAccountPermissionStore,
	initConnectedAccountPermissionListener
} from '@openmates/ui/src/stores/connectedAccountPermissionStore';
import type { MemoryRequestContent } from '@openmates/ui/src/utils/appMemoryRequests';
import { openCallCore } from '../call/core';
import { openChatOf } from '../core/nav.svelte';
import { closed } from './memoryQuestions';
import { S } from './strings';
import { thread } from './thread.svelte';

/** Shows a stored question again, e.g. after a reload. Every choice stands as when it was asked first. */
export function askAgain(chatId: string, request: MemoryRequestContent): void {
	appSettingsMemoriesPermissionStore.showDialog({
		requestId: request.request_id,
		responseTransport: request.response_transport,
		chatId,
		autoMemoryIds: request.auto_memory_ids,
		messageId: request.user_message_id,
		categories: request.categories.map(({ appId, itemType, entryCount }) => ({
			key: `${appId}-${itemType}`,
			appId,
			itemType,
			displayName: formatDisplayName(itemType),
			entryCount,
			iconGradient: getAppGradient(appId),
			selected: true
		})),
		yamlContent: '',
		createdAt: Date.now()
	});
}

/** Starts with the signed-in timeline; the returned function ends it and drops open questions. */
export function watchPermissions(): () => void {
	const waiting = new Set<string>();
	/** Code questions that have arrived and are not stored yet, by chat. */
	const arriving = new Set<string>();
	const notices = new Map<string, string>();
	const ended = new AbortController();
	const { signal } = ended;

	const keep = (e: Event): void => {
		const chatId = (e as CustomEvent<{ chatId?: string }>).detail?.chatId;
		if (chatId) waiting.add(chatId);
	};
	window.addEventListener('showAppSettingsMemoriesPermissionDialog', keep, { signal });
	window.addEventListener('showConnectedAccountPermissionRequest', keep, { signal });
	const stops = [initPermissionDialogListener(), initConnectedAccountPermissionListener()];

	let shown: string | undefined;
	stops.push(
		appSettingsMemoriesPermissionStore.subscribe(({ currentRequest, isVisible }) => {
			if (shown && !isVisible) closed.add(shown);
			shown = isVisible ? currentRequest?.requestId : undefined;
		})
	);

	// The app's own handler stores this question through the core, which needs a server-checked session.
	const onCodeQuestion = (payload: unknown): void => {
		const chatId = (payload as { chat_id?: unknown } | null)?.chat_id;
		if (typeof chatId !== 'string') return;
		openCallCore();
		arriving.add(chatId);
	};
	webSocketService.on('request_e2b_upload_consent', onCodeQuestion);
	stops.push(() => webSocketService.off('request_e2b_upload_consent', onCodeQuestion));
	const onStored = (e: Event): void => {
		const { chat_id: chatId, type } = (e as CustomEvent<{ chat_id: string; type?: string }>).detail;
		if (type !== 'system_message_added' || !arriving.delete(chatId)) return;
		waiting.add(chatId);
		if (activeChatStore.get() === chatId || notices.has(chatId)) return;
		notices.set(
			chatId,
			notificationStore.addNotificationWithOptions('info', {
				message: S.permissionWaits,
				duration: 0,
				dismissible: true,
				actionLabel: S.permissionView,
				onAction: () => openChatOf(chatId)
			})
		);
	};
	chatSyncService.addEventListener('chatUpdated', onStored);
	stops.push(() => chatSyncService.removeEventListener('chatUpdated', onStored));

	stops.push(
		activeChatStore.subscribe((chatId) => {
			if (!chatId) return;
			const notice = notices.get(chatId);
			if (notice) notificationStore.removeNotification(notice);
			notices.delete(chatId);
			// An opened chat becomes the active one after `thread` has it, so this is only "View".
			if (chatId === thread.chatId || !waiting.has(chatId)) return;
			queueMicrotask(() => {
				activeChatStore.clearActiveChat();
				openChatOf(chatId);
			});
		})
	);

	return () => {
		ended.abort();
		stops.forEach((stop) => stop?.());
		notices.forEach((notice) => notificationStore.removeNotification(notice));
		appSettingsMemoriesPermissionStore.clear();
		connectedAccountPermissionStore.clear();
	};
}
