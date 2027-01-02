/**
 * Questions of this person that the server did not take, so that they are never lost silently: the
 * card and the chat say so until an answer starts, also after a reload and after signing out and in
 * again. Only the random ids of the message and its chat are kept on the device, no words and no
 * account; for another account they match nothing. Of an Incognito chat even the ids stay in its browser
 * tab, like the chat itself. Who puts a question here: chat/refused.svelte.ts.
 */
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { chatDB } from '@repo/ui';
import { incognitoChatService } from '@openmates/ui/src/services/incognitoChatService';

const KEY = 'openmates_timeline_unsent';
/** More than this is no longer a list somebody works through; the oldest leave. */
const MOST = 50;

function read(place: Storage | undefined): [string, string][] {
	const stored = place?.getItem(KEY);
	if (!stored) return [];
	try {
		const list: unknown = JSON.parse(stored);
		if (!Array.isArray(list)) return [];
		return list.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string');
	} catch (error) {
		console.warn('[timeline] the list of questions that were not sent could not be read:', error);
		return [];
	}
}

/** Message id -> chat id. */
const marks = new SvelteMap<string, string>(read(globalThis.localStorage));
/** Those of Incognito chats: kept for this tab only. */
const tabOnly = new Set<string>();
for (const [messageId, chatId] of read(globalThis.sessionStorage)) {
	marks.set(messageId, chatId);
	tabOnly.add(messageId);
}
/** Sent again and waiting for what the server says: kept, but not shown meanwhile. */
const trying = new SvelteSet<string>();
const watchers = new Set<() => void>();

function keep(place: Storage | undefined, list: [string, string][]): void {
	if (list.length > 0) place?.setItem(KEY, JSON.stringify(list.slice(-MOST)));
	else place?.removeItem(KEY);
}

function changed(): void {
	try {
		keep(globalThis.localStorage, [...marks].filter(([id]) => !tabOnly.has(id)));
		keep(globalThis.sessionStorage, [...marks].filter(([id]) => tabOnly.has(id)));
	} catch (error) {
		// Still shown on this page; only the next visit would not know it.
		console.error('[timeline] a question that was not sent could not be noted for the next visit:', error);
	}
	watchers.forEach((tell) => tell());
}

export const isUnsent = (messageId: string): boolean => marks.has(messageId) && !trying.has(messageId);
export const hasUnsent = (chatId: string): boolean => [...marks].some(([id, chat]) => chat === chatId && !trying.has(id));
export const chatOfUnsent = (messageId: string): string | undefined => marks.get(messageId);

export function noteUnsent(messageId: string, chatId: string): void {
	trying.delete(messageId);
	if (incognitoChatService.has(chatId)) tabOnly.add(messageId);
	marks.set(messageId, chatId);
	changed();
}

export function sendingAgain(messageId: string): void {
	trying.add(messageId);
	changed();
}

export function forgetUnsent(messageId: string): void {
	trying.delete(messageId);
	if (marks.delete(messageId)) changed();
}

/** Calls `tell` after every change; returns how to stop. */
export function onUnsentChange(tell: () => void): () => void {
	watchers.add(tell);
	return () => watchers.delete(tell);
}

/** Forgets the questions that have an answer after all, for example through another device. */
export async function forgetAnswered(): Promise<void> {
	for (const [messageId, chatId] of [...marks]) {
		try {
			const messages = await chatDB.getMessagesForChat(chatId);
			const question = messages.find((m) => m.message_id === messageId);
			if (question && messages.some((m) => m.role === 'assistant' && m.created_at >= question.created_at)) forgetUnsent(messageId);
		} catch (error) {
			// The question stays noted, and the other cards do not wait for it.
			console.warn('[timeline] a chat with a question that was not sent could not be read:', error);
		}
	}
}
