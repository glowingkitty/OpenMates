/**
 * Which page of Settings is open. Apart from `core/nav.svelte.ts`, because Settings is one view
 * there: back closes the page first and leaves Settings only from the start page.
 */
import { glide } from '../core/nav.svelte';
import { findPage, pathTo, type SettingsPage } from './pageList';

/** Address of the open page; '' = the start page (on a laptop its first card is shown beside it). */
export const settingsPlace = $state({
	page: '',
	/** True while the start page stands beside the open page (laptop, sideways iPad). */
	beside: false
});

/** The page back goes up from; undefined when back leaves Settings, as in the drawing. */
export function pageToClose(pages: readonly SettingsPage[]): SettingsPage | undefined {
	const page = findPage(pages, settingsPlace.page);
	return settingsPlace.beside && !page?.parent ? undefined : page;
}

/** Title for the top bar of a page below another page; the others stand under "Settings". */
export function openTitle(pages: readonly SettingsPage[]): string | undefined {
	const page = findPage(pages, settingsPlace.page);
	return page?.parent ? page.title : undefined;
}

export function openPage(id: string): void {
	glide(() => (settingsPlace.page = id));
}

/** Goes one page up. False when there is none above: the caller leaves Settings. */
export function closePage(pages: readonly SettingsPage[]): boolean {
	if (!pageToClose(pages)) return false;
	const above = pathTo(pages, settingsPlace.page).at(-2);
	glide(() => (settingsPlace.page = above?.id ?? ''));
	return true;
}
