// contract-test-file: tooling
/** `landed()` resolves in every case: nobody waits for a transition that never reports its end. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Nav = typeof import('./nav.svelte');

/** A transition as the browser gives it, ended by the test. */
interface FakeTransition {
	end: () => void;
	fail: (reason: unknown) => void;
}
let started: FakeTransition[];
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
	const updateCallbackDone = Promise.resolve().then(change).then(() => undefined);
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
