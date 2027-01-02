/**
 * Search in Settings: the pages whose title fits, then those that fit by a keyword of the app's own
 * settings search. Only pages that exist here are found. Pure; the catalog is passed in.
 */
import type { SettingsPage } from './pageList';

export interface Keywords {
	path: string;
	keywords: readonly string[];
	/** Readable name of the page, when the catalog has one: pages without an own design are found by it. */
	title?: string;
}

/** A page of the current app drawn in the new frame (`findPage` gives it for any address). */
export type LeafOf = (path: string) => SettingsPage | undefined;

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

export function searchPages(pages: readonly SettingsPage[], query: string, catalog: readonly Keywords[], leafOf?: LeafOf): SettingsPage[] {
	const wanted = plain(query);
	if (!wanted) return [];
	const byTitle = pages.filter((page) => plain(page.title).includes(wanted));
	const byKeyword = pages.filter(
		(page) =>
			!byTitle.includes(page) &&
			catalog.some(
				(entry) =>
					(entry.path === page.id || page.also?.includes(entry.path)) &&
					entry.keywords.some((word) => plain(word).startsWith(wanted) || wanted.startsWith(`${plain(word)} `))
			)
	);
	const found = [...byTitle, ...byKeyword];
	if (!leafOf) return found;
	// Pages without an own design yet: found by their name or a keyword, opened in the frame.
	const own = (path: string) => pages.some((page) => page.id === path || page.also?.includes(path));
	for (const entry of catalog) {
		if (own(entry.path) || found.some((page) => page.id === entry.path)) continue;
		const named = entry.title !== undefined && plain(entry.title).includes(wanted);
		const keyed = entry.keywords.some((word) => plain(word).startsWith(wanted) || wanted.startsWith(`${plain(word)} `));
		const leaf = named || keyed ? leafOf(entry.path) : undefined;
		if (leaf) found.push(entry.title ? { ...leaf, title: entry.title } : leaf);
	}
	return found;
}
