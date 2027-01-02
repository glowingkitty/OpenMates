/**
 * Rules for the pages of Settings that the current app already has (`settingsRoutes.ts`) and that
 * the new design shows in its own frame (`LeafHost.svelte`). The rules repeat what the current
 * Settings window decides about which address a person may open (signed out, pair session, self-hosted,
 * admin only), so the new frame never offers a page that the current window would hide.
 */

export interface LeafPerson {
	signedIn: boolean;
	/** A pair session: account pages stay closed. */
	restricted: boolean;
	selfHosted: boolean;
	admin: boolean;
}

/** The addresses open to everyone who is not signed in (as in the current Settings window). */
function openToGuests(route: string): boolean {
	const top = route.split('/')[0];
	return (
		['interface', 'privacy', 'ai', 'apps', 'chats', 'support', 'report_issue'].includes(top) ||
		['account/connected-accounts', 'settings_memories', ALL_MEMORIES, 'shared/share', 'newsletter', 'account/delete', 'learning-mode/setup', 'pricing'].includes(route)
	);
}

/** The current app's list of all memories; `settings_memories` itself is the new design's own page. */
export const ALL_MEMORIES = 'settings_memories/all';

/** The current app's list of all use, which there stands below its billing page. */
export const USAGE = 'billing/usage';

/** The address as the current app's page knows it. */
export const appAddress = (route: string): string => (route === ALL_MEMORIES ? 'settings_memories' : route);

const SERVER_ONLY_PAID = ['server/gift-cards', 'server/free-testing-credits', 'server/anonymous-free-usage'];

/** True when this person may open the address in the new frame. No address ever leads to a mate. */
export function leafAllowed(route: string, person: LeafPerson): boolean {
	if (!route || route === 'mates' || route.startsWith('mates/')) return false;
	// The choice on this page is saved nowhere yet, so it must not look as if it were.
	if (route === 'privacy/auto-deletion/files') return false;
	if (person.selfHosted && (route === 'billing' || route.startsWith('billing/') || route === 'shared/tip' || SERVER_ONLY_PAID.includes(route))) return false;
	if (!person.selfHosted && route === 'server/openmates-key') return false;
	if (person.restricted) {
		const sessions = route === 'account/security' || route === 'account/security/sessions' || route.startsWith('account/security/sessions/');
		if (route === 'account' || (route.startsWith('account/') && !sessions) || route === 'teams' || route.startsWith('teams/') || /^(settings_memories|memories)(\/|$)/.test(route) || route === 'billing' || route.startsWith('billing/')) return false;
	}
	if (!person.signedIn) return openToGuests(route);
	if (route === 'pricing') return false;
	return !(route.startsWith('server') || route === 'logs') || person.admin;
}

/** The address one level up: `account/security/password` → `account/security`. */
export function parentRoute(route: string): string | undefined {
	const parts = route.split('/');
	parts.pop();
	// "apps/mail/skill/send" goes back to "apps/mail": the words in between name no page of their own.
	while (parts.length > 1 && GROUPS.has(parts.at(-1) as string)) parts.pop();
	return parts.length ? parts.join('/') : undefined;
}

const GROUPS = new Set(['skill', 'focus', 'content', 'model', 'provider', 'entry', 'tier', 'invites']);

/** A readable name for an address the current app gave no title for: `auto-topup` → "Auto top up". */
export function plainTitle(route: string): string {
	const last = route.split('/').at(-1) ?? route;
	const words = last.replace(/[-_]+/g, ' ').trim();
	return words ? words[0].toUpperCase() + words.slice(1) : route;
}
