/** Addresses of Settings: old ones still lead somewhere, and back always ends at the start page. */
import { describe, expect, it } from 'vitest';
import type { Component } from 'svelte';
import { findPage, pathTo, type SettingsPage } from './pageList';

const load = async () => ({ default: (() => ({})) as unknown as Component });
const pages: SettingsPage[] = [
	{ id: 'privacy', title: 'Privacy', glyph: 'sh2', load },
	{ id: 'privacy/hide-personal-data', title: 'Hide personal data', glyph: 'ey', parent: 'privacy', also: ['privacy/pii'], load },
	{ id: 'a', title: 'A', glyph: 'x', parent: 'b', load },
	{ id: 'b', title: 'B', glyph: 'x', parent: 'a', load }
];

describe('settings pages', () => {
	// contract-test: tooling
	it('finds a page by its address and by an old one', () => {
		expect(findPage(pages, 'privacy')?.title).toBe('Privacy');
		expect(findPage(pages, 'privacy/pii')?.id).toBe('privacy/hide-personal-data');
		expect(findPage(pages, 'nothing')).toBeUndefined();
	});

	// contract-test: tooling
	it('gives the way back, and ends also when two pages name each other', () => {
		expect(pathTo(pages, 'privacy/pii').map((p) => p.id)).toEqual(['privacy', 'privacy/hide-personal-data']);
		expect(pathTo(pages, 'nothing')).toEqual([]);
		expect(pathTo(pages, 'a').map((p) => p.id)).toEqual(['b', 'a']);
	});
});
