// contract-test-file: tooling
/** Choices about AI models and servers are known before anybody is signed in, or nobody gets in. */
import { get, writable } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => {
	vi.stubGlobal('$state', <T>(value: T): T => value);
	return { order: [] as string[], saved: null as unknown, key: true as boolean };
});
const profile = writable<Record<string, unknown>>({});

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
		}
	}
}));
vi.mock('@openmates/ui/src/stores/signupState', () => ({ isInSignupProcess: writable(false) }));
vi.mock('./accountCore', () => ({ bindAccountCore: vi.fn() }));
vi.mock('@repo/ui', () => {
	const signIn = async () => {
		app.order.push('sign-in');
		if (app.key) profile.update((now) => ({ ...now, username: 'sam' }));
		return app.key;
	};
	return {
		authStore: writable({ isInitialized: true, isAuthenticated: true }),
		checkAuth: signIn,
		initialize: signIn,
		cryptoReady: Promise.resolve(),
		getKeyFromStorage: async () => (app.key ? {} : null),
		get userProfile() {
			return profile;
		},
		setAuthenticatedState: () => app.order.push('signed in'),
		forcedLogoutInProgress: writable(false),
		resetForcedLogoutInProgress: vi.fn(),
		chatSyncService: {}
	};
});

import { CHOICES_UNREAD, readDeviceChoices } from './deviceChoices';
import { boot, loginSucceeded, session } from './session.svelte';

const CHOICES = { disabled_ai_models: ['model-a'], disabled_ai_servers: { 'model-b': ['server-c'] }, server_region_preference: 'global' };

beforeEach(() => {
	app.order = [];
	app.saved = { ...CHOICES, username: 'old name', credits: 5 };
	app.key = true;
	profile.set({});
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
