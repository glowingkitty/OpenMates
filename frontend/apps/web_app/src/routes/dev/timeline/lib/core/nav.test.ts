// contract-test-file: tooling
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Nav = typeof import('./nav.svelte');
let page: Nav;

describe('leaving a deleted chat', () => {
	beforeEach(async () => {
		vi.resetModules();
		// These tests run without the Svelte compiler; plain values are enough for what is checked here.
		vi.stubGlobal('$state', (value: unknown) => value);
		page = await import('./nav.svelte');
	});
	afterEach(() => vi.unstubAllGlobals());

	it('returns to the timeline from the conversation that was opened from its result', () => {
		page.openCard('gone');
		page.openChatOf('gone');
		page.leaveCards(['gone']);
		expect(page.nav.open).toBeNull();
		expect(page.nav.view).toBe('timeline');
		expect(page.historyLength()).toBe(0);
	});

	it('keeps the way back to other cards and never leads to the deleted one', () => {
		page.openCard('gone');
		page.openCard('kept');
		page.openChatOf('gone');
		page.leaveCards(['gone']);
		expect(page.nav.open).toEqual({ kind: 'card', id: 'kept', mode: 'result' });
		page.back();
		expect(page.nav.open).toBeNull();
	});

	it('leaves the person where they went meanwhile', () => {
		page.openCard('gone');
		page.go({ view: 'settings', open: null });
		page.leaveCards(['gone']);
		expect(page.nav.view).toBe('settings');
		page.back();
		expect(page.nav.open).toBeNull();
		expect(page.nav.view).toBe('timeline');
	});
});
