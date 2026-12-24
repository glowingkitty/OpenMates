import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const running = vi.hoisted(() => ({ version: 'version-a' }));
vi.mock('$app/environment', () => ({
	dev: false,
	get version() { return running.version; }
}));
vi.mock('@repo/ui/services/nativeAppShell', () => ({
	isNativeAppShell: () => true,
	reportNativeAppShellKept: () => {}
}));

let stored: Map<string, string>;
let reload: ReturnType<typeof vi.fn>;

/** One page load: fresh module state and window; only sessionStorage survives. */
async function loadPage(): Promise<EventTarget> {
	vi.resetModules();
	const page = Object.assign(new EventTarget(), { location: { reload } });
	vi.stubGlobal('window', page);
	(await import('./appShellCache')).installOutdatedCodeRecovery();
	return page;
}

/** Vite's report of a rejected dynamic import; returns whether it was swallowed. */
async function failImport(page: EventTarget, payload: Error): Promise<boolean> {
	const event = Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload });
	page.dispatchEvent(event);
	await vi.advanceTimersByTimeAsync(31_000);
	return event.defaultPrevented;
}

const missingFile = () => new TypeError('Importing a module script failed.');
const coreTimeout = () => Object.assign(new Error('shared_core_timeout'), { name: 'SharedCoreError' });

describe('repair of outdated code in the Apple app', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		running.version = 'version-a';
		stored = new Map();
		reload = vi.fn();
		vi.stubGlobal('navigator', {});
		vi.stubGlobal('sessionStorage', {
			getItem: (key: string) => stored.get(key) ?? null,
			setItem: (key: string, value: string) => void stored.set(key, value)
		});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	// contract-test: supporting surface=gui.web assertions=apple-web-interface.shell.never-raw-server-error
	it('reloads once per version, however often the reloaded page fails again', async () => {
		expect(await failImport(await loadPage(), missingFile())).toBe(true);
		expect(reload).toHaveBeenCalledTimes(1);
		for (let start = 0; start < 4; start++) {
			expect(await failImport(await loadPage(), missingFile())).toBe(false);
		}
		expect(reload).toHaveBeenCalledTimes(1);

		running.version = 'version-b';
		await failImport(await loadPage(), missingFile());
		expect(reload).toHaveBeenCalledTimes(2);
	});

	// contract-test: supporting surface=gui.web assertions=apple-web-interface.shell.never-raw-server-error
	it('leaves the page alone when the shared Rust core does not answer', async () => {
		const page = await loadPage();
		expect(await failImport(page, coreTimeout())).toBe(false);
		expect(reload).not.toHaveBeenCalled();
		expect(await failImport(page, missingFile())).toBe(true);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	// contract-test: supporting surface=gui.web assertions=apple-web-interface.shell.never-raw-server-error
	it('does not reload when it cannot remember that it did', async () => {
		vi.stubGlobal('sessionStorage', {
			getItem: () => null,
			setItem: () => { throw new Error('storage blocked'); }
		});
		await failImport(await loadPage(), missingFile());
		expect(reload).not.toHaveBeenCalled();
	});
});
