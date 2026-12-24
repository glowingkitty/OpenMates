/**
 * While someone reads further up, every card they passed keeps its place: a chat that gets a new
 * message shows its new state where it stands, instead of leaving a gap that moves all cards after
 * it. Back at Now, the cards take their new places.
 */
import type { TimelineCard, TimelineSections } from '../core/types';

type Days = TimelineSections['past'];

/** `next` with every card of the days in `shown` in its old place; chats that are gone stay gone. */
export function keepPlaces(next: TimelineSections, shown: Days): TimelineSections {
	const dayOf = new Map(next.past.flatMap((day) => day.cards.map((c) => [c.id, day.dayKey] as const)));
	const all = [...next.past.flatMap((day) => day.cards), ...next.running, ...(next.now ? [next.now] : [])];
	const known = new Map(all.map((c) => [c.id, c]));
	const moved = new Set<string>();
	for (const day of shown) {
		for (const c of day.cards) {
			const now = known.get(c.id);
			// A newer time on the same day would move the card to the end of that day.
			if (now && (dayOf.get(c.id) !== day.dayKey || now.time !== c.time)) moved.add(c.id);
		}
	}
	if (moved.size === 0) return next;

	const days = new Map(next.past.map((day) => [day.dayKey, { ...day, cards: day.cards.filter((c) => !moved.has(c.id)) }]));
	for (const day of shown) {
		if (!day.cards.some((c) => moved.has(c.id))) continue;
		const now = days.get(day.dayKey) ?? { ...day, cards: [] };
		const old = new Set(day.cards.map((c) => c.id));
		const kept = day.cards.flatMap((was): TimelineCard[] => {
			const c = known.get(was.id);
			// The old time keeps the heading of its day.
			return c ? [moved.has(c.id) ? { ...c, time: was.time } : c] : [];
		});
		days.set(day.dayKey, { ...now, cards: [...now.cards.filter((c) => !old.has(c.id) && c.time < day.cards[0].time), ...kept, ...now.cards.filter((c) => !old.has(c.id) && c.time >= day.cards[0].time)] });
	}
	return {
		...next,
		past: [...days.values()].filter((d) => d.cards.length > 0).sort((a, b) => (a.dayKey < b.dayKey ? -1 : 1)),
		running: next.running.filter((c) => !moved.has(c.id)),
		now: next.now && !moved.has(next.now.id) ? next.now : undefined
	};
}
