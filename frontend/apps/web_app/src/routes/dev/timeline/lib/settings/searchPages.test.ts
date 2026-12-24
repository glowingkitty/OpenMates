/** Settings search: titles first, then the app's keywords, and never a page that is not there. */
import { describe, expect, it } from 'vitest';
import type { Component } from 'svelte';
import type { SettingsPage } from './pageList';
import { searchPages } from './searchPages';

const load = async () => ({ default: (() => ({})) as unknown as Component });
const pages: SettingsPage[] = [
	{ id: 'ai', title: 'AI', glyph: 'sp', load },
	{ id: 'interface', title: 'Look', glyph: 'zpa', also: ['interface/dark_mode'], load }
];
const catalog = [
	{ path: 'interface/dark_mode', keywords: ['dark mode', 'Übersicht'] },
	{ path: 'ai', keywords: ['models', 'look'] },
	{ path: 'billing', keywords: ['dark'] }
];
const find = (query: string): string[] => searchPages(pages, query, catalog).map((page) => page.id);

describe('settings search', () => {
	// contract-test: tooling
	it('puts a title before a keyword', () => {
		expect(find('look')).toEqual(['interface', 'ai']);
	});

	// contract-test: tooling
	it('finds a page by the keywords of its old address, with or without accents', () => {
		expect(find('Dark')).toEqual(['interface']);
		expect(find('ubersicht')).toEqual(['interface']);
	});

	// contract-test: tooling
	it('finds nothing for an empty or an unknown query', () => {
		expect(find('  ')).toEqual([]);
		expect(find('money')).toEqual([]);
	});
});
