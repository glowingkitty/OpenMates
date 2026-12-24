/**
 * Search in Settings: the pages whose title fits, then those that fit by a keyword of the app's own
 * settings search. Only pages that exist here are found. Pure; the catalog is passed in.
 */
import type { SettingsPage } from './pageList';

export interface Keywords {
	path: string;
	keywords: readonly string[];
}

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

export function searchPages(pages: readonly SettingsPage[], query: string, catalog: readonly Keywords[]): SettingsPage[] {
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
	return [...byTitle, ...byKeyword];
}
