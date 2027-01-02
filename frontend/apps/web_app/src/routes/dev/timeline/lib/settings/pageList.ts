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
import { parentRoute } from './leaf/leafRoutes';
import { titleOf } from './leaf/leafTitles';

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
	/** Found by the search only while the server has local agents switched on, or the choice of the model for calls also counts. */
	needs?: 'agents' | 'calls';
	load: () => Promise<{ default: Component }>;
	/** A page of the current app drawn in the new frame (`leaf/LeafHost.svelte`). */
	leaf?: boolean;
}

/** The one page for an address, also for an old one. */
export function findPage(pages: readonly SettingsPage[], id: string): SettingsPage | undefined {
	return findOwnPage(pages, id) ?? leafPageOf(id);
}

/** Only the pages built in the new design (no frame page): what the start page and its cards may show. */
export function findOwnPage(pages: readonly SettingsPage[], id: string): SettingsPage | undefined {
	return pages.find((page) => page.id === id) ?? pages.find((page) => page.also?.includes(id));
}

/** Any other address of the current app: its page is drawn by `LeafHost`, back goes one level up. */
function leafPageOf(id: string): SettingsPage | undefined {
	if (!id) return undefined;
	return { id, title: titleOf(id), glyph: 'zbr', parent: parentRoute(id), leaf: true, load: () => import('./leaf/LeafHost.svelte') as unknown as ReturnType<SettingsPage['load']> };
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
