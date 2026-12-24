/**
 * Binds the shared encryption core to the signed-in account when /dev/timeline is opened directly.
 *
 * The app gets this from its main page, which is not mounted here. Without it, stored rows that
 * only the core can open (pictures of an answer) wait 15 s and fail with `embed_write_not_bound`.
 * Reads that need a server-checked session (the cloud code decision) are not covered. Importing the app's own loader registers its binder; nothing else of
 * the main page is started (no other history source, no second device session).
 * As in the app, the binding lives in this page's worker and ends with the page.
 */
import { get } from 'svelte/store';
import { userProfile } from '@repo/ui';
import { currentPrincipalBinder } from '@openmates/ui/src/services/rustCore/host/serverSessionRegistry';

/**
 * Call only after login is established. Resolves true once the core is bound to the account, false
 * when it is not (build without the core, signed out meanwhile, or a failure, which is logged).
 * Never throws: the parts that need the core show their own line.
 */
export async function bindAccountCore(stillSignedIn: () => boolean): Promise<boolean> {
	// Same build condition as the app, so other builds do not even contain the loader.
	if (import.meta.env.VITE_OPENMATES_RUST_CORE !== '1') return false;
	try {
		await import('$lib/rustCore/rustCoreLoader');
		if (!stillSignedIn()) return false;
		const id = get(userProfile).user_id;
		const bind = currentPrincipalBinder();
		if (!id || !bind) throw new Error(id ? 'no binder registered' : 'the profile has no account id');
		await bind(id);
		// Same kind of mark as the app's own core start; carries no account data.
		performance.mark('tl:core-bound');
		return true;
	} catch (error) {
		console.error('[timeline] the encryption core could not be bound to the account:', error);
		return false;
	}
}
