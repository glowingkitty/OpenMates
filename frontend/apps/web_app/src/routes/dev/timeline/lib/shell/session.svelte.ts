/**
 * Sign-in and start of /dev/timeline, self-contained (the main page `routes/+page.svelte` is
 * not mounted here). Mirrors its boot order without changing it:
 *   with a master key the choices kept on this device (`readDeviceChoices`), before anything connects;
 *   local master key + profile -> optimistic auth, then the server check (`checkAuth`);
 *   otherwise `initialize()`; IndexedDB + chat keys (`cryptoReady`) in parallel.
 * The WebSocket connects by itself once `authStore.isAuthenticated` is true, and
 * `chatSyncService` starts the phased sync when it connects, so nothing here re-implements
 * transport or sync. Signed out: a visitor who may ask without an account gets the timeline
 * (mayVisit.ts), everyone else the existing login (`Login`), unchanged.
 */
import { get } from 'svelte/store';
import {
	authStore,
	checkAuth,
	initialize,
	cryptoReady,
	getKeyFromStorage,
	userProfile,
	setAuthenticatedState,
	forcedLogoutInProgress,
	resetForcedLogoutInProgress,
	chatSyncService
} from '@repo/ui';
import { bindAccountCore } from './accountCore';
import { CHOICES_UNREAD, enterTimeline, holdQuestions, readDeviceChoices } from './deviceChoices';
import { visitor } from './visitor.svelte';

export type Phase = 'checking' | 'signedOut' | 'visiting' | 'signedIn';

export const session = $state<{ phase: Phase; error: string | null }>({ phase: 'checking', error: null });

// Referenced so the sync service is created before the socket opens (it listens for "open").
void chatSyncService;

async function hasLocalAuth(): Promise<boolean> {
	const key = await getKeyFromStorage();
	const profile = get(userProfile);
	return Boolean(key && profile?.username);
}

let unsubscribe: (() => void) | null = null;

function watchAuth(): void {
	unsubscribe?.();
	unsubscribe = authStore.subscribe((auth) => {
		if (!auth.isInitialized || auth.isAuthenticated) return;
		if (session.phase === 'signedIn') session.phase = 'signedOut';
		// The next person's choices are not known yet.
		holdQuestions();
	});
}

/** Nobody is let in while the choices about AI models and servers are unknown. */
function refuse(): void {
	session.error = CHOICES_UNREAD;
	session.phase = 'signedOut';
	watchAuth();
}

/** Runs beside the first paint; the timeline never waits for it. */
function bindCore(): void {
	void bindAccountCore(() => session.phase === 'signedIn');
}

/** A visitor wants an account, or needs one for what they just did. */
export function askLogin(): void {
	if (session.phase === 'visiting') session.phase = 'signedOut';
	visitor.here = false;
}

export async function boot(): Promise<void> {
	enterTimeline();
	session.phase = 'checking';
	session.error = null;
	visitor.here = false;
	try {
		if ((await getKeyFromStorage()) && !(await readDeviceChoices())) return refuse();
		const local = await hasLocalAuth();
		if (local) {
			if (get(forcedLogoutInProgress)) resetForcedLogoutInProgress();
			authStore.update((s) => ({ ...s, isAuthenticated: true, isInitialized: true }));
		}
		const auth = local ? checkAuth(undefined, true, true) : initialize();
		const [ok] = await Promise.all([auth, local ? cryptoReady : Promise.resolve()]);
		// A session without the master key on this device cannot decrypt anything: sign in again.
		const signedIn = ok && (await hasLocalAuth());
		if (signedIn) await cryptoReady;
		visitor.here = !signedIn && !ok && (await (await import('./mayVisit')).mayVisit());
		session.phase = signedIn ? 'signedIn' : visitor.here ? 'visiting' : 'signedOut';
		if (signedIn) bindCore();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error('[timeline] sign-in check failed:', error);
		visitor.here = false;
		session.error = `Sign-in could not be checked: ${message}`;
		session.phase = 'signedOut';
	}
	watchAuth();
}

interface LoginSuccessDetail {
	user?: { id?: string; last_opened?: string };
	inSignupFlow?: boolean;
}

/**
 * Called by the existing login on success; same steps as ActiveChat's handler. A signup that
 * is not finished continues in the app itself, so it opens there.
 */
export async function loginSucceeded(detail: LoginSuccessDetail): Promise<void> {
	if (detail.inSignupFlow) {
		window.location.href = '/';
		return;
	}
	const { isInSignupProcess } = await import('@openmates/ui/src/stores/signupState');
	if (get(isInSignupProcess)) isInSignupProcess.set(false);
	if (!(await readDeviceChoices())) return refuse();
	session.error = null;
	visitor.here = false;
	const id = detail.user?.id;
	if (id) userProfile.update((p) => ({ ...p, user_id: id }));
	setAuthenticatedState();
	await cryptoReady;
	session.phase = 'signedIn';
	bindCore();
}
