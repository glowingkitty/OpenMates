// contract-test-file: tooling
/** Choices about AI models and servers are known before anybody is signed in, or nobody gets in. */
import { get, writable } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
	// The start reads the address of the page; here it names nothing.
	vi.stubGlobal('location', { hash: '', pathname: '/', search: '' });
	return { order: [] as string[], saved: null as unknown, key: true as boolean, guests: false as boolean, link: false as boolean, leaves: false as boolean, wrote: 0, answer: null as Promise<boolean> | null, gift: vi.fn(), address: vi.fn() };
});
const profile = writable<Record<string, unknown>>({});
const auth = writable({ isInitialized: true, isAuthenticated: true });

vi.mock('@openmates/ui/src/services/modelRoutingRestrictions', () => import('../../../../../../../../packages/ui/src/services/modelRoutingRestrictions'));
vi.mock('@openmates/ui/src/stores/userProfile', () => ({
	get userProfile() {
		return profile;
	}
}));
vi.mock('@openmates/ui/src/services/userDB', () => ({
	userDB: {
		getUserProfile: async () => {
			app.order.push('read');
			await Promise.resolve();
			if (app.saved instanceof Error) throw app.saved;
			app.order.push('known');
			return app.saved;
		},
		updateUserData: () => (app.wrote += 1),
		saveUserData: () => (app.wrote += 1)
	}
}));
vi.mock('@openmates/ui/src/stores/signupState', () => ({ isInSignupProcess: writable(false) }));
vi.mock('@openmates/ui/src/stores/serverStatusStore', () => ({ markPendingGiftCardRedemption: app.gift }));
vi.mock('./mayVisit', () => ({ mayVisit: async () => app.guests }));
vi.mock('./sharedLink.svelte', () => ({ cameByLink: () => app.link, forgetLink: () => (app.link = false) }));
vi.mock('./accountCore', () => ({ bindAccountCore: vi.fn() }));
vi.mock('@repo/ui', () => {
	const signIn = async () => {
		app.order.push('sign-in');
		if (app.answer && !(await app.answer)) {
			auth.set({ isInitialized: true, isAuthenticated: false });
			return false;
		}
		if (app.key) profile.update((now) => ({ ...now, username: 'sam' }));
		return app.key;
	};
	return {
		get authStore() {
			return auth;
		},
		checkAuth: signIn,
		initialize: signIn,
		cryptoReady: Promise.resolve(),
		getKeyFromStorage: async () => (app.key ? {} : null),
		checkAndClearMasterKeyOnLoad: async () => {
			if (app.leaves) app.key = false;
		},
		loadUserProfileFromDB: async () => profile.update((now) => ({ ...now, ...(app.saved as object) })),
		get userProfile() {
			return profile;
		},
		setAuthenticatedState: () => app.order.push('signed in'),
		forcedLogoutInProgress: writable(false),
		resetForcedLogoutInProgress: vi.fn(),
		chatSyncService: {}
	};
});

import { modelRoutingRestrictionsForTurn } from '../../../../../../../../packages/ui/src/services/modelRoutingRestrictions';
import { CHOICES_UNREAD, enterTimeline, leaveTimeline, readDeviceChoices } from './deviceChoices';
import { signInConfirmed } from './confirmed';
import { askLogin, boot, loginSucceeded, session } from './session.svelte';
import { visitor } from './visitor.svelte';
import { isInSignupProcess } from '@openmates/ui/src/stores/signupState';

const CHOICES = { disabled_ai_models: ['model-a'], disabled_ai_servers: { 'model-b': ['server-c'] }, server_region_preference: 'global' };

/** What the send path does with the profile in memory: the rules that go out, or a refusal. */
const rules = () => modelRoutingRestrictionsForTurn(get(profile));

beforeEach(() => {
	leaveTimeline();
	auth.set({ isInitialized: true, isAuthenticated: true });
	app.wrote = 0;
	app.order = [];
	app.saved = { ...CHOICES, username: 'old name', credits: 5 };
	app.key = true;
	app.guests = false;
	app.answer = null;
	app.leaves = false;
	profile.set({});
	isInSignupProcess.set(false);
	location.hash = '';
	app.gift.mockClear();
	app.address.mockClear();
	vi.stubGlobal('history', { state: null, replaceState: app.address });
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

it('takes over exactly the three choices and leaves the rest of the profile to the server', async () => {
	profile.set({ username: 'new name', credits: 9 });
	expect(await readDeviceChoices()).toBe(true);
	expect(get(profile)).toEqual({ username: 'new name', credits: 9, ...CHOICES });
});

it('nothing switched off yet is no fault', async () => {
	app.saved = { server_region_preference: 'eu' };
	expect(await readDeviceChoices()).toBe(true);
	expect(get(profile)).toMatchObject({ server_region_preference: 'eu' });
});

it.each([
	['the read fails', new Error('blocked')],
	['there is no saved profile', null],
	['a saved choice cannot be used', { ...CHOICES, disabled_ai_models: ['not a model'] }]
])('when %s, nobody is signed in and servers in the EU are preferred', async (_why, saved) => {
	app.saved = saved;
	profile.set({ server_region_preference: 'global' });
	await boot();
	expect(app.order).not.toContain('sign-in');
	expect(session).toMatchObject({ phase: 'signedOut', error: CHOICES_UNREAD });
	expect(get(profile).server_region_preference).toBe('eu');
	await loginSucceeded({ user: { id: 'u' } });
	expect(app.order).not.toContain('signed in');
	expect(session).toMatchObject({ phase: 'signedOut', error: CHOICES_UNREAD });
});

it('the choices are known before sign-in begins', async () => {
	await boot();
	expect(app.order).toEqual(['read', 'known', 'sign-in']);
	expect(session).toMatchObject({ phase: 'signedIn', error: null });
	expect(get(profile)).toMatchObject(CHOICES);
});

it('without a key nothing is read, and a login reads them first', async () => {
	app.key = false;
	await boot();
	expect(app.order).toEqual(['sign-in']);
	expect(session).toMatchObject({ phase: 'signedOut', error: null });
	app.key = true;
	await loginSucceeded({ user: { id: 'u' } });
	expect(app.order).toEqual(['sign-in', 'read', 'known', 'signed in']);
	expect(session.phase).toBe('signedIn');
	expect(get(profile)).toMatchObject(CHOICES);
});

it('whoever holds a shared link gets in where no visitor does, until an account signs in', async () => {
	app.key = false;
	app.guests = false;
	app.link = true;
	await boot();
	expect(session).toMatchObject({ phase: 'visiting', confirmed: true });
	app.key = true;
	await loginSucceeded({ user: { id: 'u' } });
	expect(app.link, 'the account no longer needs the link').toBe(false);
});

it('a visitor gets in without an account, nothing is read, and the login ends the visit', async () => {
	app.key = false;
	app.guests = true;
	await boot();
	expect(app.order).toEqual(['sign-in']);
	expect(session).toMatchObject({ phase: 'visiting', error: null });
	expect(visitor.here).toBe(true);
	expect(rules, 'no question goes out as if it came from an account').toThrow();
	askLogin();
	expect(session.phase).toBe('signedOut');
	expect(visitor.here).toBe(false);
	app.key = true;
	await loginSucceeded({ user: { id: 'u' } });
	expect(session.phase).toBe('signedIn');
	expect(get(profile)).toMatchObject(CHOICES);
});

/** A page without an account, on which somebody has begun the sign-up. */
async function signingUp(): Promise<void> {
	app.key = false;
	auth.set({ isInitialized: true, isAuthenticated: false });
	await boot();
	expect(session).toMatchObject({ phase: 'signedOut', error: null });
	isInSignupProcess.set(true);
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const signIn = () => auth.set({ isInitialized: true, isAuthenticated: true });

it.each([
	['ends before the account is signed in', [() => isInSignupProcess.set(false), signIn]],
	['ends after the account is signed in', [signIn, () => isInSignupProcess.set(false)]]
])('a sign-up that %s opens the timeline, and the first question may go out', async (_order, steps) => {
	await signingUp();
	expect(rules).toThrow();
	steps.forEach((step) => step());
	await vi.waitFor(() => expect(session).toMatchObject({ phase: 'signedIn', confirmed: true, error: null }));
	expect(await signInConfirmed()).toBe(true);
	expect(rules()).toEqual(CHOICES);
});

it('a sign-up that was left does not open the timeline in the middle of a later login', async () => {
	await signingUp();
	isInSignupProcess.set(false);
	await settle();
	signIn();
	await settle();
	expect(session.phase).toBe('signedOut');
	await loginSucceeded({ user: { id: 'u' } });
	expect(session.phase).toBe('signedIn');
});

it('an account whose sign-up goes on stays in it', async () => {
	await signingUp();
	isInSignupProcess.set(false);
	isInSignupProcess.set(true);
	signIn();
	await settle();
	expect(session.phase).toBe('signedOut');
});

it('after a sign-up nobody gets in while the choices cannot be read', async () => {
	await signingUp();
	app.saved = new Error('blocked');
	isInSignupProcess.set(false);
	signIn();
	await vi.waitFor(() => expect(session.error).toBe(CHOICES_UNREAD));
	expect(session.phase).toBe('signedOut');
	expect(rules).toThrow();
});

it('a gift card is kept before the sign-up, whose end takes its link out of the address', async () => {
	location.hash = '#gift-card=AB23-CDEF-4567';
	await signingUp();
	expect(app.gift).toHaveBeenCalledExactlyOnceWith('AB23-CDEF-4567');
	expect(app.address).not.toHaveBeenCalled();
	isInSignupProcess.set(false);
	signIn();
	await vi.waitFor(() => expect(session.phase).toBe('signedIn'));
	expect(app.address).toHaveBeenCalledExactlyOnceWith(null, '', '/');
});

it('a login leaves the link of a gift card in the address, where the page for redeeming finds it', async () => {
	location.hash = '#gift-card=AB23-CDEF-4567';
	app.key = false;
	await boot();
	app.key = true;
	await loginSucceeded({ user: { id: 'u' } });
	expect(session.phase).toBe('signedIn');
	expect(app.gift).toHaveBeenCalledOnce();
	expect(app.address).not.toHaveBeenCalled();
});

it('with an account nobody is a visitor', async () => {
	app.guests = true;
	await boot();
	expect(session.phase).toBe('signedIn');
	expect(visitor.here).toBe(false);
});

it('holds every question from the start until the choices are read, and saves nothing of it', async () => {
	profile.set({ username: 'sam' });
	const started = boot();
	expect(rules).toThrow();
	await started;
	expect(rules()).toEqual(CHOICES);
	expect(app.wrote).toBe(0);
});

it('keeps holding when the choices cannot be read after a login', async () => {
	app.key = false;
	await boot();
	app.saved = new Error('blocked');
	profile.update((now) => ({ ...now, username: 'sam' }));
	await loginSucceeded({ user: { id: 'u' } });
	expect(rules).toThrow();
	expect(app.wrote).toBe(0);
});

it('holds again after a sign-out, also when the profile is reset', async () => {
	await boot();
	profile.set({});
	auth.set({ isInitialized: true, isAuthenticated: false });
	expect(session.phase).toBe('signedOut');
	expect(rules).toThrow();
	profile.set({ username: '' });
	expect(rules).toThrow();
	await loginSucceeded({ user: { id: 'u' } });
	expect(rules()).toEqual(CHOICES);
});

it('the current app gets back what was there, and is never held later', async () => {
	const before = { username: 'sam', disabled_ai_models: ['model-z'], server_region_preference: 'global' };
	profile.set(before);
	app.saved = new Error('blocked');
	await boot();
	expect(rules).toThrow();
	leaveTimeline();
	expect(get(profile)).toEqual(before);
	auth.set({ isInitialized: true, isAuthenticated: false });
	expect(get(profile)).toEqual(before);
	profile.set({});
	enterTimeline();
	leaveTimeline();
	expect(get(profile).disabled_ai_models).toBeUndefined();
	expect(rules().disabled_ai_models).toEqual([]);
	expect(app.wrote).toBe(0);
});

it.each([true, false])('shows what is stored here before the server has answered, then follows its answer (%s)', async (known) => {
	let say: (known: boolean) => void = () => undefined;
	app.answer = new Promise((resolve) => (say = resolve));
	const started = boot();
	await vi.waitFor(() => expect(session.phase).toBe('signedIn'));
	expect(session.confirmed).toBe(false);
	let asked: boolean | null = null;
	const waiting = signInConfirmed().then((confirmed) => (asked = confirmed));
	await new Promise((resolve) => setTimeout(resolve, 5));
	expect(asked).toBeNull();
	say(known);
	await Promise.all([started, waiting]);
	expect(asked).toBe(known);
	expect(session).toMatchObject({ phase: known ? 'signedIn' : 'signedOut', confirmed: known });
});

it('a question that waited for a refused account does not go out as a visitor', async () => {
	let say: (known: boolean) => void = () => undefined;
	app.answer = new Promise((resolve) => (say = resolve));
	app.guests = true;
	const started = boot();
	await vi.waitFor(() => expect(session.phase).toBe('signedIn'));
	const waited = signInConfirmed();
	say(false);
	await started;
	expect(await waited).toBe(false);
	expect(session).toMatchObject({ phase: 'visiting', confirmed: true });
	expect(await signInConfirmed()).toBe(true);
});

it.each([
	['a key', { key: false }],
	['a key that is meant to be kept', { leaves: true }],
	['a name in the saved profile', { saved: CHOICES }]
])('without %s on this device nothing shows before the answer', async (_what, stored) => {
	let say: (known: boolean) => void = () => undefined;
	app.answer = new Promise((resolve) => (say = resolve));
	Object.assign(app, stored);
	const started = boot();
	await vi.waitFor(() => expect(app.order).toContain('sign-in'));
	await new Promise((resolve) => setTimeout(resolve, 5));
	expect(session).toMatchObject({ phase: 'checking', confirmed: false });
	say(false);
	await started;
	expect(session.phase).toBe('signedOut');
});
