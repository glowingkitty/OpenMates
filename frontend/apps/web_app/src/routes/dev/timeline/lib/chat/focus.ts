/**
 * The presses on a focus mode's card, carried out with the calls the current app uses
 * (ActiveChat.svelte). Preventing it must reach the server: the server starts the focus mode by
 * itself a few seconds after the card appears, so hiding the card alone changes nothing.
 */
import { chatMetadataCache } from '@openmates/ui/src/services/chatMetadataCache';
import { chatSyncService } from '@openmates/ui/src/services/chatSyncService';
import { encryptWithChatKey } from '@openmates/ui/src/services/cryptoService';
import { chatDB } from '@openmates/ui/src/services/db';
import { chatKeyManager } from '@openmates/ui/src/services/encryption/ChatKeyManager';
import { deactivateFocusForChat } from '@openmates/ui/src/services/projectFocusSendPreflight';
import { webSocketService } from '@openmates/ui/src/services/websocketService';
import { activeChatFocusStore } from '@openmates/ui/src/stores/activeChatFocusStore';
import { notificationStore } from '@openmates/ui/src/stores/notificationStore';

export interface FocusPress {
	focusId: string;
	appId?: string;
	focusModeName?: string;
	embedId?: string;
	chatId: string;
}

const NOT_STOPPED = 'Focus mode could not be deactivated. Please try again.';

/** The line the chat keeps about it on every device, encrypted here; without the chat's key nothing is sent. */
async function note(press: FocusPress, verb: 'Rejected' | 'Stopped'): Promise<void> {
	const words = `${verb} ${press.focusModeName || press.focusId} focus mode.`;
	const key = await chatKeyManager.getKey(press.chatId);
	const encrypted = key ? await encryptWithChatKey(words, key) : null;
	if (!encrypted) {
		console.warn('[timeline/chat] the note about a focus mode is not kept: the key of the chat is not here');
		return;
	}
	const message = {
		message_id: `${press.chatId.slice(-10)}-${crypto.randomUUID()}`,
		chat_id: press.chatId,
		role: 'system' as const,
		content: words,
		created_at: Math.floor(Date.now() / 1000),
		encrypted_content: encrypted
	};
	await chatDB.saveMessage({ ...message, status: 'sending' });
	await webSocketService.sendMessage('chat_system_message_added', {
		chat_id: press.chatId,
		message: { message_id: message.message_id, role: 'system', encrypted_content: encrypted, created_at: message.created_at }
	});
	const synced = { ...message, status: 'synced' as const };
	await chatDB.saveMessage(synced);
	chatSyncService.dispatchEvent(
		new CustomEvent('chatUpdated', { detail: { chat_id: press.chatId, type: 'system_message_added', newMessage: synced } })
	);
}

function keepNote(press: FocusPress, verb: 'Rejected' | 'Stopped'): Promise<void> {
	return note(press, verb).catch((error: unknown) => console.error('[timeline/chat] keeping the note about a focus mode failed', error));
}

/** The answer goes on without the focus mode; one that has started meanwhile is switched off by the server. */
export async function preventFocus(press: FocusPress): Promise<void> {
	try {
		await webSocketService.sendMessage('focus_mode_rejected', {
			chat_id: press.chatId,
			focus_id: press.focusId,
			...(press.embedId ? { embed_id: press.embedId } : {})
		});
	} catch (error) {
		// It will start, so the person has to know.
		console.error('[timeline/chat] preventing the focus mode failed', error);
		notificationStore.error(NOT_STOPPED);
		return;
	}
	await keepNote(press, 'Rejected');
}

export async function stopFocus(press: FocusPress, withNote = false): Promise<void> {
	const { chatId, focusId } = press;
	try {
		await deactivateFocusForChat({
			chatId,
			focusId,
			sendCatalogDeactivation: (payload) => webSocketService.sendMessage('chat_focus_mode_deactivate', payload)
		});
	} catch (error) {
		console.error('[timeline/chat] stopping the focus mode failed', error);
		notificationStore.error(NOT_STOPPED);
		return;
	}
	const chat = await chatDB.getChat(chatId);
	if (chat) await chatDB.updateChat({ ...chat, encrypted_active_focus_id: null });
	chatMetadataCache.invalidateChat(chatId);
	activeChatFocusStore.clearActiveFocus(chatId);
	if (withNote) await keepNote(press, 'Stopped');
}

/** Address of the page about it in the app's settings, or the project a focus mode belongs to. */
export function focusPlace(focusId: string, appId: string | undefined): { projectId: string } | { settings: string } | undefined {
	if (focusId.startsWith('project-focus:')) return { projectId: focusId.split(':')[1] };
	if (!focusId || !appId) return undefined;
	return { settings: `apps/${appId}/focus/${focusId.includes('-') ? focusId.split('-').slice(1).join('-') : focusId}` };
}
