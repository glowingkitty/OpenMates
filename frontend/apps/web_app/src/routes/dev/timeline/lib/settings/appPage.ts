/**
 * Opens a page of the current app's settings for everything that is not built here. The address of
 * the page the person leaves names it, so the browser's back returns to it.
 */

/** `route` as in the app's settingsRoutes, for example `billing/invoices`; without it the start page. */
export function openAppPage(route = ''): void {
	location.assign(route ? `/#settings/${route}` : '/#settings');
}
