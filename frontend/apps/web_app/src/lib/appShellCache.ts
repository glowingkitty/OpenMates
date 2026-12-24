// frontend/apps/web_app/src/lib/appShellCache.ts
/**
 * @file appShellCache.ts
 * @description Starts the device-kept app shell (src/service-worker.ts) inside
 * the Apple app's web interface, and recovers from outdated code without ever
 * showing a raw error page (TASK-6546).
 *
 * Owner report, TestFlight 118 (19 Dec): after six web deploys the page kept
 * on the phone asked for code files that no longer existed, and SvelteKit fell
 * into its "500 Internal Error" page. Two parts fix that:
 * - Inside the Apple app the service worker keeps this version's start document
 *   and files, so a start never depends on the server (browsers: unchanged, no
 *   service worker, see static/sw.js).
 * - Everywhere, a failed code load reloads the page once, quietly, which loads
 *   a matching document and its files; it never loops (one try per app version).
 *
 * Design: docs/architecture/apple/web-interface-shell.md ("App shell on the device")
 * Specification: specifications/features/apple-web-interface/specification.yml
 * Assertions: apple-web-interface.shell.device-app-shell, apple-web-interface.shell.never-raw-server-error
 */

import { dev, version } from '$app/environment';
import { isNativeAppShell, reportNativeAppShellKept } from '@repo/ui/services/nativeAppShell';

const RECOVERY_KEY = 'om-code-recovery-version';
const RECOVERY_SETTLE_MS = 800;
const ACTIVATION_WAIT_MS = 3_000;
const INSTALL_WAIT_MS = 8_000;

/** Registers the app shell worker in the Apple app's web interface; no-op elsewhere. */
export function startAppShellCache(): void {
	if (!isNativeAppShell() || !('serviceWorker' in navigator)) return;
	navigator.serviceWorker
		.register('/service-worker.js', { type: dev ? 'module' : 'classic', updateViaCache: 'none' })
		.then(async (registration) => {
			await navigator.serviceWorker.ready;
			reportNativeAppShellKept(true);
			console.info('[AppShellCache] app shell kept on the device', {
				controlled: !!navigator.serviceWorker.controller,
				waiting: !!registration.waiting
			});
		})
		.catch((error: unknown) => {
			reportNativeAppShellKept(false);
			console.warn('[AppShellCache] app shell worker not available:', error);
		});
}

/**
 * Lets a downloaded new version take over before a reload, so the reload shows
 * it. Resolves false when there is none or it did not take over in time.
 */
export async function activateNewAppShellVersion(): Promise<boolean> {
	if (!('serviceWorker' in navigator)) return false;
	const registration = await navigator.serviceWorker.getRegistration();
	if (!registration) return false;
	// No new version waiting yet: ask for it now and give its (small) install a
	// moment, so the reload never lands on the same outdated version again
	// (owner, 22 Dec: the iPhone app stayed blank on an outdated version).
	if (!registration.waiting) await installNewVersion(registration);
	const waiting = registration.waiting;
	if (!waiting) return false;
	const tookOver = new Promise<boolean>((resolve) => {
		navigator.serviceWorker.addEventListener('controllerchange', () => resolve(true), { once: true });
		setTimeout(() => resolve(false), ACTIVATION_WAIT_MS);
	});
	waiting.postMessage({ type: 'activate-new-version' });
	return tookOver;
}

async function installNewVersion(registration: ServiceWorkerRegistration): Promise<void> {
	try {
		await registration.update();
	} catch (error) {
		console.warn('[AppShellCache] update check failed:', error);
		return;
	}
	const installing = registration.installing;
	if (!installing) return;
	await new Promise<void>((resolve) => {
		const done = () => installing.state !== 'installing' && resolve();
		installing.addEventListener('statechange', done);
		setTimeout(resolve, INSTALL_WAIT_MS);
	});
}

/**
 * Reloads once to get a document whose files exist. Returns false when this app
 * version already tried that (the marker survives the reload), or when the
 * marker cannot be kept: a real fault then shows instead of a reload loop.
 */
export function recoverFromOutdatedCode(reason: string): boolean {
	// Browsers keep their behaviour; only the Apple app recovers quietly.
	if (!isNativeAppShell() || leavingPage) return false;
	if (recoveryPending) return true;
	try {
		if (sessionStorage.getItem(RECOVERY_KEY) === version) return false;
	} catch {
		console.warn('[AppShellCache] recovery marker not readable, not reloading');
		return false;
	}
	recoveryPending = true;
	// A navigation in progress also aborts pending imports: wait a moment and
	// stay out of its way, so only a real failure on a page that stays reloads.
	setTimeout(() => {
		if (leavingPage) {
			recoveryPending = false;
			return;
		}
		try {
			sessionStorage.setItem(RECOVERY_KEY, version);
		} catch {
			console.warn('[AppShellCache] recovery marker not stored, not reloading');
			recoveryPending = false;
			return;
		}
		console.warn('[AppShellCache] reloading after a code load failure:', reason);
		void activateNewAppShellVersion()
			.catch((error: unknown) => console.warn('[AppShellCache] new version not activated:', error))
			.then(() => window.location.reload());
	}, RECOVERY_SETTLE_MS);
	return true;
}

let leavingPage = false;
let recoveryPending = false;

/**
 * Vite reports every rejection of a wrapped dynamic import, also an error the
 * loaded code threw itself. The shared Rust core not answering is such an
 * error: its files are there, so a reload repairs nothing.
 */
function isSharedCoreFailure(error: unknown): boolean {
	return error instanceof Error && error.name === 'SharedCoreError';
}

/** A dynamic import of an outdated file fails: reload instead of an error page. */
export function installOutdatedCodeRecovery(): void {
	window.addEventListener('beforeunload', () => (leavingPage = true));
	window.addEventListener('pagehide', () => (leavingPage = true));
	window.addEventListener('pageshow', () => (leavingPage = false));
	window.addEventListener('vite:preloadError', (event) => {
		if (isSharedCoreFailure(event.payload)) return;
		if (recoverFromOutdatedCode('preload')) event.preventDefault();
	});
}
