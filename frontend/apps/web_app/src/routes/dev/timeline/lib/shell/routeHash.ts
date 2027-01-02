/**
 * A link in the form of the old app's address (`#chat-id=...`, `#settings/...`) opens its place in
 * the timeline. Used for taps on notifications; the links of mails and shared pages use it too.
 */
import { follow, targetOf } from './links';

/** False when the hash is no link of the app and nothing was opened. */
export function routeHash(hash: string): boolean {
	const target = targetOf(hash.startsWith('#') ? hash : `#${hash}`);
	if (!target) return false;
	follow(target);
	return true;
}
