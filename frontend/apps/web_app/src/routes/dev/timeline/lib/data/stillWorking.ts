/**
 * Ends "Working on your reply" on a card whose answer is there. The word that a chat is done can get
 * lost on its way to this device; the app then asks the server again only when the window gets the
 * focus or the connection comes back. Here it is asked again while a chat counts as working although
 * its last message is a finished answer. The server decides: a chat that still works stays so.
 */
import { chatDB, chatSyncService } from '@repo/ui';

export const ASK_AGAIN_MS = 10_000;
/** Newest rows of a chat among which its last message is; a call leaves notes between them. */
const NEWEST = 4;

async function isAnswered(chatId: string): Promise<boolean> {
	const { messages } = await chatDB.getMessageWindowForChat(chatId, { direction: 'latest', limit: NEWEST });
	const last = [...messages].sort((a, b) => a.created_at - b.created_at).findLast((m) => m.role !== 'system');
	return last?.role === 'assistant' && !!last.content && last.status !== 'streaming' && last.status !== 'processing';
}

let working: ReadonlySet<string> = new Set();
let timer: ReturnType<typeof setInterval> | undefined;

async function look(): Promise<void> {
	try {
		for (const id of working) if (await isAnswered(id)) return await chatSyncService.refreshChatActivity();
	} catch (error) {
		console.warn('[timeline] Whether a chat still works could not be looked up', error);
	}
}

/** The chats that count as working now; an empty set ends the asking. */
export function watchWorking(ids: ReadonlySet<string>): void {
	working = ids;
	if (ids.size > 0) timer ??= setInterval(() => void look(), ASK_AGAIN_MS);
	else {
		clearInterval(timer);
		timer = undefined;
	}
}
