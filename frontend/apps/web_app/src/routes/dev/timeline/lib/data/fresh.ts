/**
 * The fresh answer: a chat that finished while the person was here stays large under Now until they
 * move on. They move on by opening something else, by asking something new, or by coming back later.
 */
import type { Open, View } from '../core/nav.svelte';
import type { TimelineCard } from '../core/types';

/** Away for this long, the person comes back to a new visit. */
export const AWAY_MS = 30 * 60_000;

/**
 * The fresh answer after the cards changed. `before`: the chats that ran until now. `large`: the
 * card that stood under Now.
 */
export function freshAfter(
	fresh: string | null,
	before: ReadonlySet<string>,
	cards: readonly TimelineCard[],
	large: string | undefined
): string | null {
	const runs = cards.filter((c) => c.state === 'running');
	if (runs.some((c) => !before.has(c.id))) return null;
	const stopped = cards.filter((c) => c.state !== 'running' && before.has(c.id)).sort((a, b) => b.time - a.time);
	const held = stopped.find((c) => c.id === large);
	if (held) return held.id;
	if (stopped.length > 0 && runs.length === 0) return stopped[0].id;
	return cards.some((c) => c.id === fresh) ? fresh : null;
}

/** Whether what is open now, or the page the person went to, is something else than the fresh answer. */
export function movedOn(fresh: string, open: Open, view: View): boolean {
	if (open) return open.kind !== 'card' || open.id !== fresh;
	return view !== 'timeline';
}
