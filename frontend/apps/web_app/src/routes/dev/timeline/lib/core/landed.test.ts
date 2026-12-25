// contract-test-file: tooling
/** `landed()` resolves in every case, and an opening screen holds a glide up for a short time only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Nav = typeof import('./nav.svelte');

/** A transition as the browser gives it, ended by the test. */
interface FakeTransition {
	end: () => void;
	fail: (reason: unknown) => void;
}
let started: FakeTransition[];
/** What the browser waits for before it takes the new picture. */
let built: boolean[];
let nav: Nav;

function startViewTransition(change: () => Promise<void>): Partial<ViewTransition> {
	let end = (): void => {};
	let fail = (_reason: unknown): void => {};
	const finished = new Promise<undefined>((resolve, reject) => {
		end = () => resolve(undefined);
		fail = reject;
	});
	started.push({ end, fail });
	// The browser applies the change after it has taken the old picture, never within the call.
	const turn = built.push(false) - 1;
	const updateCallbackDone = Promise.resolve().then(change).then(() => void (built[turn] = true));
	return { finished, updateCallbackDone, ready: Promise.resolve(undefined) };
}

function browser(opts: { transitions: boolean; reduced: boolean }): void {
	vi.stubGlobal('document', opts.transitions ? { startViewTransition } : {});
	vi.stubGlobal('matchMedia', () => ({ matches: opts.reduced }));
}

/** Says whether `landed()`, asked now, has resolved. */
function asked(): { done: boolean } {
	const state = { done: false };
	void nav.landed().then(() => (state.done = true));
	return state;
}
const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
	vi.useFakeTimers();
	vi.resetModules();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	started = [];
	built = [];
	// These tests run without the Svelte compiler; plain values are enough for what is checked here.
	vi.stubGlobal('$state', (value: unknown) => value);
	browser({ transitions: true, reduced: false });
	nav = await import('./nav.svelte');
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('landed', () => {
	it('resolves at once when nothing glides, as after opening by address or a reload', async () => {
		const state = asked();
		await pass(0);
		expect(state.done).toBe(true);
	});

	it.each([
		['with reduced motion', { transitions: true, reduced: true }],
		['in an engine without transitions', { transitions: false, reduced: false }]
	])('resolves at once %s', async (_name, opts) => {
		browser(opts);
		nav.openCard('bridge', 'chat');
		const state = asked();
		await pass(0);
		expect(started).toHaveLength(0);
		expect(nav.nav.open).toEqual({ kind: 'card', id: 'bridge', mode: 'chat' });
		expect(state.done).toBe(true);
	});

	it('waits for the end of a glide', async () => {
		nav.openCard('bridge', 'chat');
		const state = asked();
		await pass(550);
		expect(state.done).toBe(false);
		started[0].end();
		await pass(0);
		expect(state.done).toBe(true);
	});

	it('resolves when the glide is skipped or its change fails', async () => {
		nav.openCard('bridge', 'chat');
		const state = asked();
		await pass(0);
		started[0].fail(new Error('skipped'));
		await pass(0);
		expect(state.done).toBe(true);
	});

	it('waits for the second glide when a second tap breaks off the first', async () => {
		nav.openCard('bridge', 'chat');
		const state = asked();
		await pass(100);
		nav.back();
		started[0].end();
		await pass(0);
		expect(state.done).toBe(false);
		started[1].end();
		await pass(0);
		expect(state.done).toBe(true);
	});

	it('resolves after the limit when an end is never reported, and again for the next one', async () => {
		nav.openCard('bridge', 'chat');
		const state = asked();
		await pass(999);
		expect(state.done).toBe(false);
		await pass(1);
		expect(state.done).toBe(true);
		nav.back();
		const next = asked();
		started[1].end();
		await pass(0);
		expect(next.done).toBe(true);
	});

	it('leaves no timer behind', async () => {
		asked();
		await pass(0);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('holdGlide', () => {
	const noted = vi.fn();
	/** Opens a card whose screen asks the glide to wait. */
	function openHeld(until: Promise<void>): { asked: boolean } {
		const state = { asked: false };
		nav.go({ open: { kind: 'card', id: 'bridge', mode: 'chat' } }, { also: () => (state.asked = nav.holdGlide(until, noted)) });
		return state;
	}
	beforeEach(() => noted.mockReset());

	it('starts the glide as soon as the first words stand', async () => {
		let stand = (): void => {};
		const state = openHeld(new Promise((resolve) => (stand = resolve)));
		await pass(60);
		expect(state.asked).toBe(true);
		// Waiting within the transition would show the finished screen before the glide in Safari's engine.
		expect(started).toHaveLength(0);
		expect(nav.opening.ahead).toBe(true);
		stand();
		await pass(0);
		expect(built).toEqual([true]);
		expect(nav.opening.ahead).toBe(false);
		expect(noted).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('starts it without them when they take too long, and says so first', async () => {
		const calls: { ms: number; built: boolean[] }[] = [];
		const tapped = performance.now();
		noted.mockImplementation(() => void calls.push({ ms: performance.now() - tapped, built: [...built] }));
		openHeld(new Promise(() => {}));
		await pass(149);
		expect(built).toEqual([]);
		await pass(1);
		expect(calls).toEqual([{ ms: 150, built: [] }]);
		expect(built).toEqual([true]);
	});

	it('holds up neither the next glide nor one that is already on its way', async () => {
		openHeld(new Promise(() => {}));
		await pass(150);
		expect(nav.holdGlide(new Promise(() => {}), noted)).toBe(false);
		nav.back();
		await pass(0);
		expect(built).toEqual([true, true]);
	});

	it('gives way to a change that comes while the card is still built', async () => {
		openHeld(new Promise(() => {}));
		await pass(50);
		nav.back();
		expect(nav.opening.ahead).toBe(false);
		await pass(300);
		expect(built).toEqual([true]);
		expect(nav.nav.open).toBeNull();
	});

	it('is refused when more than the card changes, or a card is open already', async () => {
		const answers: boolean[] = [];
		const also = (): void => void answers.push(nav.holdGlide(new Promise(() => {}), noted));
		nav.go({ open: { kind: 'card', id: 'bridge', mode: 'chat' }, view: 'timeline' }, { also });
		await pass(0);
		nav.go({ open: { kind: 'card', id: 'bridge', mode: 'result' } }, { also });
		await pass(0);
		expect(answers).toEqual([false, false]);
		expect(built).toEqual([true, true]);
	});

	it('does not wait without a glide', () => {
		browser({ transitions: true, reduced: true });
		expect(openHeld(new Promise(() => {})).asked).toBe(false);
	});
});

describe('beforeCardOpens', () => {
	it('is called at the tap, before the glide, and not when a card is open already', () => {
		const calls: { id: string; started: number }[] = [];
		const end = nav.beforeCardOpens((id) => calls.push({ id, started: started.length }));
		nav.go({ view: 'timeline' });
		expect(calls).toEqual([]);
		nav.openCard('bridge');
		expect(calls).toEqual([{ id: 'bridge', started: 1 }]);
		Object.assign(nav.nav, { open: { kind: 'card', id: 'bridge', mode: 'chat' } });
		nav.openChatOf('thanks');
		expect(calls).toHaveLength(1);
		Object.assign(nav.nav, { open: null });
		end();
		nav.openCard('bridge');
		expect(calls).toHaveLength(1);
	});
});
