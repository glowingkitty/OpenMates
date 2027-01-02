/**
 * Waits until this device knows its conversation chat, so that words said right after opening
 * the page are sent instead of refused. The chat's id is often known before the chat itself:
 * the sync brings it a moment later. Nothing is written into a chat that is not stored here,
 * because its key is missing then.
 */
import { get } from 'svelte/store';
import { chatDB } from '@openmates/ui/src/services/db';
import { chatSyncService } from '@openmates/ui/src/services/chatSyncService';
import { phasedSyncState } from '@openmates/ui/src/stores/phasedSyncStateStore';
import { getActiveTeamContextSnapshot, isActiveTeamContext } from '@openmates/ui/src/stores/teamStore';
import { userProfile } from '@openmates/ui/src/stores/userProfile';

/** Longest wait for the account and the sync; then the words stay in the field. */
export const LIMIT_MS = 45_000;
/** The sync stores older chats shortly after it has said that it is finished. */
export const LATE_CHATS_MS = 5_000;
const LOOK_AGAIN_MS = 250;

/** The words may not be sent now: the conversation did not arrive in time, or the sender changed. */
export class NotReadyError extends Error {
	constructor(reason = 'The conversation is not on this device yet') {
		super(reason);
		this.name = 'NotReadyError';
	}
}

/** When the sync has really finished, and for whom; null until then. */
let finished: { user: string | null; at: number } | null = null;
let watching = false;

const user = (): string | null => get(userProfile).user_id ?? null;

/**
 * Remembers the account and team that are active when the words are sent off. The returned check
 * is false as soon as either has changed, also when it was changed back. The team store counts
 * every change; the account's own arrival after opening the page counts as one and is allowed,
 * unless it brings another team with it.
 */
export function rememberSender(): () => boolean {
	const account = user();
	const { teamId, epoch } = getActiveTeamContextSnapshot();
	return () => {
		if (user() === account) return isActiveTeamContext(teamId, epoch);
		return account === null && isActiveTeamContext(teamId, epoch + 1);
	};
}

/** Idempotent. The app also reports "complete" when it gave up waiting; that does not count. */
export function watchSync(): void {
	if (watching) return;
	watching = true;
	// Finished before the timeline was opened: its event is gone, the state is all there is.
	if (get(phasedSyncState).initialSyncCompleted) finished = { user: user(), at: Date.now() };
	chatSyncService.addEventListener('phasedSyncComplete', (event) => {
		const detail = (event as CustomEvent<{ synthetic?: boolean } | undefined>).detail;
		if (!detail?.synthetic) finished = { user: user(), at: Date.now() };
	});
}

export function stopIfChanged(sameSender: () => boolean): void {
	if (!sameSender()) throw new NotReadyError('The account or team changed while the words were waiting');
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));

/**
 * The conversation chat, once it is stored on this device. Null when there is none to go on
 * with: the person never had one, or the finished sync did not bring it (it was deleted).
 * `currentId` is read again each time, because the server may name another chat meanwhile.
 * Throws when `sameSender` no longer holds: the words belong to the account and team before.
 */
export async function conversationOnDevice(
	currentId: () => string | null,
	sameSender: () => boolean
): Promise<string | null> {
	watchSync();
	const end = Date.now() + LIMIT_MS;
	for (;;) {
		stopIfChanged(sameSender);
		const now = user();
		// The id is kept per account, so without an account there is nothing to look up.
		if (now) {
			const id = currentId();
			if (!id) return null;
			// Asked before the look, so a chat stored in between is not missed.
			const complete = finished?.user === now && Date.now() - finished.at >= LATE_CHATS_MS;
			const chat = await chatDB.getChat(id);
			stopIfChanged(sameSender);
			if (chat) return id;
			if (complete && currentId() === id) return null;
		}
		if (Date.now() >= end) throw new NotReadyError();
		await pause();
	}
}
