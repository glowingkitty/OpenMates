/**
 * What the old main page started when the app opened, and what the Apple app and the browser rely
 * on, now started by the timeline page: push notifications, the "ready" signal and the theme for the
 * Apple app, the kept app files of the Apple app, the start times, the picture of the start screen
 * and the taps on notifications. Behaviour only; the sync, the keys and the recovery stay in the
 * shared core (`session.svelte.ts` starts them).
 */
import { chatSyncService, consumeNativeRoutes, pushNotificationService, startNativeAppShell } from '@repo/ui';
import { isNativeAppShell, reportNativeStartScreen } from '@repo/ui/services/nativeAppShell';
import { startAppShellCache } from '$lib/appShellCache';
import { markShellStart, watchShellSync } from '$lib/shellStartTimes';
import type { session as Session } from './session.svelte';

let started = false;

/** Starts once per page load; returns what stops the part that listens for taps on notifications. */
export function startApp(): () => void {
	if (started) return () => undefined;
	started = true;
	// Registers the worker, refreshes the permission and checks for a subscription; never blocks.
	pushNotificationService.initialize().catch((error) => console.error('[timeline] push service did not start:', error));
	// Tells the Apple app the page is ready (start times, taps waiting for the page), mirrors the theme.
	startNativeAppShell();
	// Keeps the app files on the device for fast and offline starts (Apple app only).
	startAppShellCache();
	markShellStart('shell-page-mounted');
	watchShellSync(chatSyncService);
	// A tap on a notification: the app hands over a link; it opens once the sign-in is known.
	let stopRoutes: (() => void) | null = null;
	const wait = setInterval(() => {
		void import('./session.svelte').then(async ({ session }) => {
			if (session.phase === 'checking' || stopRoutes) return;
			clearInterval(wait);
			const { routeHash } = await import('./routeHash');
			stopRoutes = consumeNativeRoutes((hash) => routeHash(hash));
		});
	}, 200);
	return () => {
		clearInterval(wait);
		stopRoutes?.();
	};
}

/** The Apple app keeps a picture of the start screen; told once the sign-in is known and the first drawing stands. */
export function startScreenShown(state: typeof Session): void {
	if (!isNativeAppShell()) return;
	const signedIn = state.phase === 'signedIn';
	requestAnimationFrame(() => requestAnimationFrame(() => reportNativeStartScreen({ signedIn, hasChats: signedIn })));
}

let backgroundStarted = false;

/**
 * The background parts of the app (job runners for tasks, memories, chat orchestration and project
 * files, remote commands and their relays, memory expiry, log collection, tracing, test hooks) hang on
 * the app's `initializeApp`. They start once, when the sign-in is confirmed and the screen has been
 * drawn and the browser is idle, so they never add to the first load; the runners remove themselves
 * when the person logs out. Returns what cancels a start that has not happened yet.
 */
export function startBackgroundParts(): () => void {
	if (backgroundStarted) return () => undefined;
	const run = (): void => {
		if (backgroundStarted) return;
		backgroundStarted = true;
		void import('@openmates/ui/src/app').then(({ initializeApp }) => initializeApp({ skipAuthInitialization: true }));
	};
	if (typeof requestIdleCallback === 'function') {
		const id = requestIdleCallback(run, { timeout: 3000 });
		return () => cancelIdleCallback(id);
	}
	const id = setTimeout(run, 1000);
	return () => clearTimeout(id);
}
