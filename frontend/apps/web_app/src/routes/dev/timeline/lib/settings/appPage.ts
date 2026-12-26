/**
 * Opens a page of Settings that is not one of the new design's own pages by name, as the current app
 * calls it (`settingsRoutes.ts`, e.g. `billing/invoices`). It is drawn in the new frame
 * (`leaf/LeafHost.svelte`) and back returns to the page it was opened from.
 */
import { openPage } from './place.svelte';

/** `route` as in the app's settingsRoutes; without it the start page. */
export function openAppPage(route = ''): void {
	openPage(route);
}
