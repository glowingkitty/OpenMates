/**
 * The choices about AI models and servers that are kept on this device only: models and servers a
 * person switched off, and whether servers in the EU come first. The current app reads them with the
 * saved profile when it starts; here they are read before sign-in begins, because every question
 * carries them and an unsent one may go out as soon as the connection is open.
 */
import { modelRoutingRestrictionsForTurn } from '@openmates/ui/src/services/modelRoutingRestrictions';
import { userDB } from '@openmates/ui/src/services/userDB';
import { userProfile } from '@openmates/ui/src/stores/userProfile';

export const CHOICES_UNREAD = 'Your choices about AI models and servers could not be read, so nothing is sent. Reload the page to try again.';

/**
 * False when they cannot be read: the caller then lets nobody in, so no question goes out as if
 * everything were allowed, and servers in the EU are preferred.
 */
export async function readDeviceChoices(): Promise<boolean> {
	try {
		const saved = await userDB.getUserProfile();
		if (!saved) throw new Error('the saved profile is not available');
		// The check of the send path itself: what it refuses is not a choice that can be kept to.
		modelRoutingRestrictionsForTurn(saved);
		userProfile.update((now) => ({
			...now,
			disabled_ai_models: saved.disabled_ai_models,
			disabled_ai_servers: saved.disabled_ai_servers,
			server_region_preference: saved.server_region_preference
		}));
		return true;
	} catch (error) {
		console.error('[timeline] the choices about AI models and servers could not be read:', error);
		userProfile.update((now) => ({ ...now, server_region_preference: 'eu' }));
		return false;
	}
}
