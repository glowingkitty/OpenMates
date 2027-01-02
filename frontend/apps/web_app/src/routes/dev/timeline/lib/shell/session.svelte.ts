/**
 * Sign-in and start of /dev/timeline, self-contained (the main page `routes/+page.svelte` is
 * not mounted here). Mirrors its boot order without changing it:
 *   with a master key the choices kept on this device (`readDeviceChoices`), before anything connects;
 *   local master key + profile -> optimistic auth, the stored cards show, then the server check
 *   (`checkAuth`), which confirms them or signs out as in the app; what is sent waits for it;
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
	checkAndClearMasterKeyOnLoad,
	loadUserProfileFromDB,
	userProfile,
	setAuthenticatedState,
	forcedLogoutInProgress,
	resetForcedLogoutInProgress,
	chatSyncService
} from '@repo/ui';
import { go } from '../core/nav.svelte';
import { giftCodeOf, keepGiftCode } from './giftLink';
import { cameByLink, forgetLink } from './sharedLink.svelte';
import { signupStepOf } from './signupLink';
import { currentSignupStep, getStepFromPath, isInSignupProcess, isSignupPath, primeSignupLocation } from '@openmates/ui/src/stores/signupState';
import { bindAccountCore } from './accountCore';
import { askServer } from './confirmed';
import { CHOICES_UNREAD, enterTimeline, holdQuestions, readDeviceChoices } from './deviceChoices';
import { visitor } from './visitor.svelte';

export type Phase = 'checking' | 'signedOut' | 'visiting' | 'signedIn';

/** `confirmed`: the server has said who this is. Until then only what is stored here is shown. */
export const session = $state<{ phase: Phase; error: string | null; confirmed: boolean }>({ phase: 'checking', error: null, confirmed: false });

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
		if (session.phase === 'signedIn') {
			session.phase = 'signedOut';
			session.confirmed = false;
		}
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

/** Back from the login to the start screen, for somebody who may be here without an account (mayVisit.ts). */
export function lookAround(): void {
	if (session.phase !== 'signedOut') return;
	// Only the timeline is open without an account; every other view would lead back to the login.
	go({ view: 'timeline', open: null });
	visitor.here = true;
	session.confirmed = true;
	session.phase = 'visiting';
	askServer()(true);
}

/** The app's own sign-up from its first step, as a link to it opens it. */
export function startSignup(): void {
	currentSignupStep.set(getStepFromPath('signup/basics'));
	isInSignupProcess.set(true);
}

/** Shows what is stored on this device while the server is still asked; `boot` itself reports a failure. */
function showStored(): void {
	void cryptoReady.then(
		() => {
			if (session.phase === 'checking' && get(authStore).isAuthenticated) session.phase = 'signedIn';
		},
		() => undefined
	);
}

let unsubscribeSignup: (() => void) | null = null;
let wasSigningUp = false;

/** The sign-up is part of the app's own login; when it ends with an account, the timeline opens. */
function watchSignup(): void {
	unsubscribeSignup?.();
	unsubscribeSignup = isInSignupProcess.subscribe((signingUp) => {
		if (signingUp) {
			wasSigningUp = true;
			return;
		}
		if (!wasSigningUp) return;
		wasSigningUp = false;
		// The app ends the sign-up first and signs in right after, in the same step: look when that step is over.
		// Somebody who left the sign-up has no account by then, and a later login opens the timeline itself.
		queueMicrotask(() => {
			if (session.phase === 'signedOut' && !get(isInSignupProcess) && get(authStore).isAuthenticated) void finishSignup();
		});
	});
}

async function finishSignup(): Promise<void> {
	// As after a login: until these are read every question is held, also the first one of a new account.
	if (!(await readDeviceChoices())) return refuse();
	await cryptoReady;
	if (session.phase === 'signedIn') return;
	// The sign-up redeems the gift card it was opened with; its link would offer the used card again.
	if (giftCodeOf(location.hash)) history.replaceState(history.state, '', location.pathname + location.search);
	session.error = null;
	visitor.here = false;
	forgetLink();
	session.phase = 'signedIn';
	session.confirmed = true;
	askServer()(true);
	bindCore();
}

/** An account whose sign-up is not finished goes on where it stopped, in the sign-up of the login; no reload. */
async function resumeSignup(lastOpened: string | undefined): Promise<boolean> {
	if (!lastOpened || !isSignupPath(lastOpened)) return false;
	if (import.meta.env.VITE_OPENMATES_RUST_CORE === '1') await primeSignupLocation(lastOpened);
	currentSignupStep.set(getStepFromPath(lastOpened));
	isInSignupProcess.set(true);
	wasSigningUp = true;
	session.error = null;
	session.phase = 'signedOut';
	session.confirmed = false;
	return true;
}

/** Whoever holds a shared link sees what it opens; everybody else by the app's rules for visitors. */
async function visitorComesIn(): Promise<boolean> {
	return cameByLink() || (await import('./mayVisit')).mayVisit();
}

export async function boot(): Promise<void> {
	watchSignup();
	enterTimeline();
	// Kept before the sign-up can be opened: it shows what a gift card changes and redeems it.
	keepGiftCode(location.hash);
	session.phase = 'checking';
	session.error = null;
	session.confirmed = false;
	visitor.here = false;
	const answered = askServer();
	try {
		// A key that was not meant to be kept goes first, so nothing of its account shows.
		await checkAndClearMasterKeyOnLoad();
		if (await getKeyFromStorage()) {
			if (!(await readDeviceChoices())) {
				answered(false);
				return refuse();
			}
			await loadUserProfileFromDB();
		}
		const local = await hasLocalAuth();
		if (local) {
			if (get(forcedLogoutInProgress)) resetForcedLogoutInProgress();
			authStore.update((s) => ({ ...s, isAuthenticated: true, isInitialized: true }));
		}
		// Before the answer, so that a refused sign-in takes the cards away at that moment.
		if (local) watchAuth();
		const auth = local ? checkAuth(undefined, true, true) : initialize();
		// Nobody is signed in here: whether a visitor may come in is asked beside the sign-in answer, not after it.
		const visit = local ? null : visitorComesIn();
		if (local) showStored();
		const [ok] = await Promise.all([auth, local ? cryptoReady : Promise.resolve()]);
		// A session without the master key on this device cannot decrypt anything: sign in again.
		const signedIn = ok && (await hasLocalAuth());
		if (signedIn) await cryptoReady;
		if (signedIn && !get(forcedLogoutInProgress) && (await resumeSignup(get(userProfile).last_opened))) {
			answered(false);
			watchAuth();
			return;
		}
		visitor.here = !signedIn && !ok && (await (visit ?? visitorComesIn()));
		// A link to the sign-up (/#signup/<step>) opens the sign-up of the login at that step, for someone without an account here.
		const signupStep = signedIn ? null : signupStepOf(location.hash);
		if (signupStep) {
			visitor.here = false;
			currentSignupStep.set(getStepFromPath(`signup/${signupStep}`));
			isInSignupProcess.set(true);
			wasSigningUp = true;
			history.replaceState(history.state, '', location.pathname + location.search);
		}
		session.phase = signedIn ? 'signedIn' : visitor.here ? 'visiting' : 'signedOut';
		session.confirmed = signedIn || visitor.here;
		answered(signedIn);
		// What waited was meant for an account; from here on a visitor asks as one.
		if (visitor.here) askServer()(true);
		if (signedIn) {
			forgetLink();
			bindCore();
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error('[timeline] sign-in check failed:', error);
		visitor.here = false;
		session.error = `Sign-in could not be checked: ${message}`;
		session.phase = 'signedOut';
		session.confirmed = false;
		answered(false);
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
	if (detail.inSignupFlow && (await resumeSignup(detail.user?.last_opened))) {
		const id = detail.user?.id;
		if (id) userProfile.update((p) => ({ ...p, user_id: id }));
		setAuthenticatedState();
		return;
	}
	if (get(isInSignupProcess)) isInSignupProcess.set(false);
	if (!(await readDeviceChoices())) return refuse();
	session.error = null;
	visitor.here = false;
	const id = detail.user?.id;
	if (id) userProfile.update((p) => ({ ...p, user_id: id }));
	setAuthenticatedState();
	forgetLink();
	await cryptoReady;
	session.phase = 'signedIn';
	session.confirmed = true;
	askServer()(true);
	bindCore();
}
