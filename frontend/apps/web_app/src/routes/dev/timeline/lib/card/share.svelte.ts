/**
 * Which chat is being shared: set by "Share" in the three-dot menu and under an answer, shown
 * by card/ShareSheet.svelte. Whether a chat may be shared is the current app's own rule.
 */
import { get } from 'svelte/store';
import { authStore, type Chat } from '@repo/ui';
import { canShareChat } from '@openmates/ui/src/services/chatSharing';

export const share = $state<{ chat: Chat | null }>({ chat: null });

export function mayShare(chat: Chat | null): boolean {
	return canShareChat(chat, get(authStore).isAuthenticated);
}

/** Closes the sheet; true when it was open (Escape, back). */
export function closeShare(): boolean {
	if (!share.chat) return false;
	share.chat = null;
	return true;
}
