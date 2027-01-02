/**
 * Flag-on (VITE_OPENMATES_RUST_CORE) catch-up of messages deleted while this
 * device was away: the page adapter over the `sync` unit op `messageDeletionPlan`
 * (packages/openmates-rust/src/web_sync/message_deletions.rs).
 *
 * Rust decides which local messages a page of the account's deletion list
 * removes. The page only fetches, reads the local rows of the named chats,
 * applies the plan and remembers how far it got. Spec: architecture.sync
 * (sync.deletion.offline-device-catches-up).
 */
import { get } from 'svelte/store';
import { getApiEndpoint } from '../../../config/api';
import { computeSHA256 } from '../../../message_parsing/utils';
import { userProfile } from '../../../stores/userProfile';
import type { ChatSynchronizationService } from '../../chatSyncService';
import { chatDB } from '../../db';
import { embedStore } from '../../embedStore';
import { applyMessageDeletion } from '../../messageDeletionApply';
import { MESSAGE_DELETIONS_CURSOR_KEY as CURSOR_KEY } from '../../pendingChatDeletions';
import { getWorkspaceCacheIdentity } from '../../workspaceQueryCache';
import { syncCall } from './syncUnitClient';

/** Same page size as the server's upper bound. */
const PAGE_LIMIT = 200;

let running: Promise<void> | null = null;

/** The stored point belongs to one account; another account starts at the beginning. */
function readCursor(account: string): string | null {
	const stored = localStorage.getItem(CURSOR_KEY);
	return stored?.startsWith(`${account}|`) ? stored.slice(account.length + 1) || null : null;
}

async function localRows(chatIds: Iterable<string>): Promise<Array<Record<string, unknown>>> {
	const rows: Array<Record<string, unknown>> = [];
	for (const chatId of chatIds) {
		const transaction = await chatDB.getTransaction('messages', 'readonly');
		await new Promise<void>((resolve, reject) => {
			const request = transaction.objectStore('messages').index('chat_id').openCursor(IDBKeyRange.only(chatId));
			request.onsuccess = () => {
				const cursor = request.result;
				if (!cursor) return resolve();
				const { chat_id, message_id, role, status } = cursor.value as Record<string, unknown>;
				rows.push({ chat_id, message_id, role, status });
				cursor.continue();
			};
			request.onerror = () => reject(request.error);
		});
	}
	return rows;
}

/** Embeds that belong to this message and that no other chat uses. */
async function ownEmbeds(chatId: string, messageId: string): Promise<string[]> {
	const [hashedChatId, hashedMessageId] = await Promise.all([computeSHA256(chatId), computeSHA256(messageId)]);
	const own: string[] = [];
	for (const embed of await embedStore.getEmbedsByHashedChatId(hashedChatId)) {
		if (!embed.embed_id || embed.hashed_message_id !== hashedMessageId) continue;
		if (await embedStore.isEmbedUsedByOtherChats(await computeSHA256(embed.embed_id), hashedChatId)) continue;
		own.push(embed.embed_id);
	}
	return own;
}

async function catchUp(service: ChatSynchronizationService): Promise<void> {
	const identity = getWorkspaceCacheIdentity();
	const userId = get(userProfile).user_id;
	if (!identity || !userId) return;
	const account = await computeSHA256(`${getApiEndpoint('/v1')}|${userId}`);
	const current = () => getWorkspaceCacheIdentity() === identity;
	let cursor = readCursor(account);
	for (let more = true; more; ) {
		const query = new URLSearchParams({ limit: String(PAGE_LIMIT), ...(cursor ? { cursor } : {}) });
		const response = await fetch(getApiEndpoint(`/v1/chats/message-deletions?${query}`), { credentials: 'include' });
		if (!response.ok) throw new Error(`deletion list answered ${response.status}`);
		const page = (await response.json()) as { deletions: Array<{ chat_id: string }> };
		if (!current()) return;
		const rows = await localRows(new Set(page.deletions.map((entry) => entry.chat_id)));
		const plan = await syncCall('messageDeletionPlan', { cursor, page, rows });
		for (const { chatId, messageId } of plan.remove) {
			if (!current()) return;
			await applyMessageDeletion(service, chatId, messageId, await ownEmbeds(chatId, messageId));
		}
		if (!current()) return;
		// Only now: a page that was interrupted is read again next time.
		cursor = plan.cursor;
		if (cursor) localStorage.setItem(CURSOR_KEY, `${account}|${cursor}`);
		more = plan.more;
	}
}

/**
 * Removes what this account deleted while the device was away. Runs after each
 * completed Personal sync; a failure keeps every local message and is retried
 * at the next one.
 */
export function catchUpMessageDeletions(service: ChatSynchronizationService): Promise<void> {
	running ??= catchUp(service)
		.catch((error) => {
			console.warn('[ChatSyncService] Deleted messages were not caught up; next sync tries again:', error);
		})
		.finally(() => { running = null; });
	return running;
}
