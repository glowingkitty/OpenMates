/**
 * The server answers a shared chat link (`/share/chat/<id>#key=...`) with a page that sends the
 * browser to `/#share-chat-id=<id>&key=...`. This turns that address back into the page of the
 * shared chat. The key stays in the part after `#`: it is never part of a request to the server.
 */
export function shareRedirect(hash: string): string | null {
	const prefix = '#share-chat-id=';
	if (!hash.startsWith(prefix)) return null;
	const rest = hash.slice(prefix.length);
	const amp = rest.indexOf('&');
	if (amp < 1) return null;
	const id = rest.slice(0, amp);
	if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
	return `/share/chat/${id}#${rest.slice(amp + 1)}`;
}
