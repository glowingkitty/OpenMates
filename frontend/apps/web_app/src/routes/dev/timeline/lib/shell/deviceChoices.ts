/**
 * The choices about AI models and servers that are kept on this device only: models and servers a
 * person switched off, and whether servers in the EU come first. The current app reads them with the
 * saved profile when it starts; here they are read before sign-in begins, because every question
 * carries them and an unsent one may go out as soon as the connection is open.
 */
import { modelRoutingRestrictionsForTurn } from '@openmates/ui/src/services/modelRoutingRestrictions';
import { userDB } from '@openmates/ui/src/services/userDB';
import { userProfile, type UserProfile } from '@openmates/ui/src/stores/userProfile';

export const CHOICES_UNREAD = 'Your choices about AI models and servers could not be read, so nothing is sent. Reload the page to try again.';

/**
 * Stopgap until sending itself waits for the choices (Task TASK-1521): a list the send path refuses,
 * so a question from before stays waiting and its next try sends it. In memory only; the profile is
 * saved field by field, and nothing saves this one.
 */
const UNUSABLE = [''];

type Choices = Pick<UserProfile, 'disabled_ai_models' | 'server_region_preference'>;

let onTimeline = false;
/** What the list replaced, while it is held. */
let replaced: Choices | null = null;
let stopWatching: (() => void) | null = null;

/** Nothing is sent from now on. A sign-out resets the profile, so the list is put back then. */
export function holdQuestions(): void {
	if (!onTimeline || stopWatching) return;
	stopWatching = userProfile.subscribe((now) => {
		if (now.disabled_ai_models === UNUSABLE) return;
		replaced = { disabled_ai_models: now.disabled_ai_models, server_region_preference: now.server_region_preference };
		userProfile.update((profile) => ({ ...profile, disabled_ai_models: UNUSABLE, server_region_preference: 'eu' }));
	});
}

function stopHolding(): Choices | null {
	stopWatching?.();
	stopWatching = null;
	const before = replaced;
	replaced = null;
	return before;
}

export function enterTimeline(): void {
	onTimeline = true;
	holdQuestions();
}

/** The profile in memory lives on in the current app: it gets back what was there before. */
export function leaveTimeline(): void {
	onTimeline = false;
	const before = stopHolding();
	if (before) userProfile.update((now) => ({ ...now, ...before }));
}

/**
 * False when they cannot be read: the caller then lets nobody in, and questions stay held, so none
 * goes out as if everything were allowed.
 */
export async function readDeviceChoices(): Promise<boolean> {
	try {
		const saved = await userDB.getUserProfile();
		if (!saved) throw new Error('the saved profile is not available');
		// The check of the send path itself: what it refuses is not a choice that can be kept to.
		modelRoutingRestrictionsForTurn(saved);
		stopHolding();
		userProfile.update((now) => ({
			...now,
			disabled_ai_models: saved.disabled_ai_models,
			disabled_ai_servers: saved.disabled_ai_servers,
			server_region_preference: saved.server_region_preference
		}));
		return true;
	} catch (error) {
		console.error('[timeline] the choices about AI models and servers could not be read:', error);
		return false;
	}
}
