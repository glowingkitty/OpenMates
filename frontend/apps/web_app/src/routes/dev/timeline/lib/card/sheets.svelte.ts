/**
 * Which sheet lies over the opened card (share, move to a project, report): set by the
 * three-dot menu and by the actions under an answer, shown by CardScreen. Who may share or
 * move a chat is the current app's own rule.
 */
import { get } from 'svelte/store';
import { authStore, type Chat } from '@repo/ui';
import { canShareChat } from '@openmates/ui/src/services/chatSharing';
import { reportIssueStore } from '@openmates/ui/src/stores/reportIssueStore';

export type SheetKind = 'share' | 'move' | 'report';

export const sheet = $state<{
	/** `answerId`: the answer whose share button was tapped. */
	open: { kind: SheetKind; chat: Chat; answerId?: string } | null;
}>({ open: null });

export function mayShare(chat: Chat | null): boolean {
	return canShareChat(chat, get(authStore).isAuthenticated);
}

/** The move itself checks again (chatProjectService); this only hides an entry that cannot work. */
export function mayMove(chat: Chat): boolean {
	return get(authStore).isAuthenticated && !chat.is_incognito && !chat.is_shared_by_others;
}

export function openSheet(kind: SheetKind, chat: Chat, answerId?: string): void {
	sheet.open = { kind, chat, answerId };
}

/** Opens the app's report form, with a first line already written when one is given. */
export function openReport(chat: Chat, title?: string): void {
	reportIssueStore.set(title ? { title, shareChat: !chat.is_incognito } : null);
	openSheet('report', chat);
}

/** Closes the sheet; true when one was open (Escape, back). */
export function closeSheet(): boolean {
	if (!sheet.open) return false;
	sheet.open = null;
	return true;
}
