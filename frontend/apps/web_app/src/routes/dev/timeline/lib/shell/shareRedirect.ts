/**
 * The server answers a shared chat link (`/share/chat/<id>#key=...`) and a shared result link
 * (`/share/embed/<id>#key=...`) with a page that sends the browser to `/#share-chat-id=<id>&key=...`
 * or `/#embed-id=<id>&fullscreen=true&key=...`. This turns that address back into the page of the
 * shared chat or result. The key stays in the part after `#`: it is never part of a request to the
 * server. A link to a public event without a key leads to the page of that event; any other result without a key is no share link.
 */
import { getOpenMatesEventBySlug } from '../../../../../../../../packages/ui/src/data/openmatesEvents';

const ID = /^[A-Za-z0-9_-]+$/;

export function shareRedirect(hash: string): string | null {
	const chat = split(hash, '#share-chat-id=');
	if (chat?.rest) return `/share/chat/${chat.id}#${chat.rest}`;
	const embed = split(hash, '#embed-id=');
	if (!embed) return null;
	const rest = embed.rest.split('&').filter((part) => part && part !== 'fullscreen=true').join('&');
	if (rest.includes('key=')) return `/share/embed/${embed.id}#${rest}`;
	// A public event of the website needs no key: its own page shows it.
	const event = rest ? undefined : getOpenMatesEventBySlug(embed.id);
	return event ? `/events/${event.slug}` : null;
}

function split(hash: string, prefix: string): { id: string; rest: string } | null {
	if (!hash.startsWith(prefix)) return null;
	const rest = hash.slice(prefix.length);
	const amp = rest.indexOf('&');
	const id = amp < 0 ? rest : rest.slice(0, amp);
	if (!ID.test(id)) return null;
	return { id, rest: amp < 0 ? '' : rest.slice(amp + 1) };
}
