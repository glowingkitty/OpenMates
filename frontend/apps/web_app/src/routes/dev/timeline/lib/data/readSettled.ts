/**
 * Reading while the account settles: signing in and changing the team empty the app's caches, and a
 * read that was under way is then dropped (WorkspaceCacheDiscardedError). That is no failure: the same
 * read, asked again, gets the data of the account that is here now.
 */
import { getWorkspaceCacheIdentity, WorkspaceCacheDiscardedError } from '@openmates/ui/src/services/workspaceQueryCache';

/** A sign-in empties the caches a few times in a row; more than this is a fault and is reported. */
const MOST_READS = 4;

/** The value of the read; asked again when it was dropped, as long as somebody is signed in. */
export async function readSettled<T>(read: () => Promise<T>): Promise<T> {
	for (let n = 1; ; n++) {
		try {
			return await read();
		} catch (error) {
			if (!(error instanceof WorkspaceCacheDiscardedError) || n === MOST_READS || !getWorkspaceCacheIdentity()) throw error;
		}
	}
}

/** True for a read that was dropped because nobody is signed in any more: nothing to report. */
export function droppedBySignOut(error: unknown): boolean {
	return error instanceof WorkspaceCacheDiscardedError && !getWorkspaceCacheIdentity();
}
