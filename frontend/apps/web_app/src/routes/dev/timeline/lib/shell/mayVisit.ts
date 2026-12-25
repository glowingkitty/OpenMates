/**
 * Whether this browser may use the timeline without an account, by the current app's own rules.
 * Not if someone has signed in here before, or if the server offers no free questions. When the
 * free questions are used up the visitor still sees their own chats, and is told when asking.
 */
import { get } from 'svelte/store';
import { loadGuestAccessPhase, resolveGuestComposerState } from '@openmates/ui/src/components/enter_message/guestComposerState';
import { serverStatusStore } from '@openmates/ui/src/stores/serverStatusStore';
import { getLastAuthMethod } from '@openmates/ui/src/utils/lastAuthMethod';

export async function mayVisit(): Promise<boolean> {
	const lastAuthMethod = getLastAuthMethod();
	if (lastAuthMethod) return false;
	const phase = await loadGuestAccessPhase();
	const status = get(serverStatusStore).status?.anonymous_free_usage;
	const access = resolveGuestComposerState({ phase, status, lastAuthMethod, fileAttachmentPending: false });
	return access.kind === 'send' || (access.kind === 'account' && access.reason === 'usage_limit');
}
