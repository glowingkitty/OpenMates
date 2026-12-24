/**
 * Tells "another account or workspace" from "the account of this page is known now". The app
 * clears its caches for both, the second one on every page load. Things kept on the device for the
 * next visit must outlive that one, and only that one.
 */
import { get } from 'svelte/store';
import { activeTeamContext } from '@openmates/ui/src/stores/teamStore';
import { userProfile } from '@openmates/ui/src/stores/userProfile';
import { registerWorkspaceCacheClear } from '@openmates/ui/src/services/workspaceCacheLifecycle';

/** Calls `known` when a page learns whose it is, in the personal workspace, and `forget` whenever the app clears its caches otherwise. */
export function onAccountChange(forget: () => void, known: () => void): () => void {
	let account = get(userProfile).user_id;
	return registerWorkspaceCacheClear(() => {
		const before = account;
		account = get(userProfile).user_id;
		const begins = before === null && account !== null && get(activeTeamContext).teamId === null;
		(begins ? known : forget)();
	});
}
