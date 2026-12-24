/**
 * The pages of Settings: address, title, icon, the page above it, and the component that draws it.
 *
 * An address is the name the current app uses for the same page (`settingsRoutes.ts`), so links and
 * the voice assistant reach it in both interfaces. A page is listed only when it works: a row
 * without a page here is not shown, never a dead one. Components load when they are opened.
 *
 * Each owner adds entries to the list of their own file under `pages/`; this file joins them.
 */
import type { Component } from 'svelte';

export interface SettingsPage {
	/** Address, e.g. `privacy/hide-personal-data`. */
	id: string;
	title: string;
	/** Name in `core/glyphs.ts`. */
	glyph: string;
	/** Address of the page that back leads to; none = the start page of Settings. */
	parent?: string;
	/** Other addresses that open the same page (old links). */
	also?: readonly string[];
	load: () => Promise<{ default: Component }>;
}

/** The one page for an address, also for an old one. */
export function findPage(pages: readonly SettingsPage[], id: string): SettingsPage | undefined {
	return pages.find((page) => page.id === id) ?? pages.find((page) => page.also?.includes(id));
}

/** The pages from the start page down to this one; back goes along it, last entry first. */
export function pathTo(pages: readonly SettingsPage[], id: string): SettingsPage[] {
	const path: SettingsPage[] = [];
	let page = findPage(pages, id);
	while (page && !path.includes(page)) {
		path.unshift(page);
		page = page.parent ? findPage(pages, page.parent) : undefined;
	}
	return path;
}
