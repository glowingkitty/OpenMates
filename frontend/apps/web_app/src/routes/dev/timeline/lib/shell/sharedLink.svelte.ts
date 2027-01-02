/**
 * What a shared link opened. The share pages fetch and unlock it, keep it on this device and lead
 * to the main address. Whoever holds the link may see it there without an account, also where
 * visitors are not let in otherwise; asking something still follows the rules for visitors.
 */

/** Set by the share pages for this tab; the app's sign-out also leaves the opened content alone while it is there. */
const OPENED = 'openmates_shared_chat_redirect';

export const sharedLink = $state({
	/** A shared result that stands open without a chat around it. */
	result: null as { embedId: string; type: string } | null
});

/** The share page of a result calls this before it leads to the main address. */
export function openSharedResult(embedId: string, type: string): void {
	sessionStorage.setItem(OPENED, embedId);
	sharedLink.result = { embedId, type };
}

/** This tab was opened by a shared link. */
export const cameByLink = (): boolean => sessionStorage.getItem(OPENED) !== null;

/** With an account the link is no longer needed to be let in. */
export const forgetLink = (): void => sessionStorage.removeItem(OPENED);
