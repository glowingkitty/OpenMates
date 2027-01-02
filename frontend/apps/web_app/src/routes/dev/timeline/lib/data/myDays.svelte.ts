/**
 * What the morning and evening summary show (contract: data/myDays.svelte.ts): the account's real
 * chats that finished in the last night or day and the questions that are still open. Nothing is
 * written for the summary or made up.
 */
import { nav } from '../core/nav.svelte';
import type { TimelineCard } from '../core/types';
import { timeline } from './cards.svelte';
import { daySpan, dueToday, finishedIn, nightSpan, type QuietTimes, type Span } from './myDaysTime';
import { USUAL_TIMES } from './usualHours';

/** The quiet hours as set ("07:30"), once their part is here; until then the usual hours. */
const parts = import.meta.glob<{ quietHours: { from: string; until: string } }>('./quietHours.svelte.ts', { eager: true });
const plain = (clock: string): string => clock.replace(/^0(?=\d:)/, '');
export function quietTimes(): QuietTimes {
	const set = parts['./quietHours.svelte.ts']?.quietHours;
	return set ? { start: plain(set.from), end: plain(set.until) } : USUAL_TIMES;
}

/** What comes next (workflows, tasks, reminders), once that part is here; until then nothing. */
const planned = import.meta.glob<{ nextUp: { cards: TimelineCard[]; error: string | null } }>('./next.svelte.ts', { eager: true });

class MyDays {
	/** Worked out again when the chats or the part of the day change. */
	#spans = $derived.by((): { night: Span; day: Span } => {
		void nav.dayPart;
		void timeline.all;
		const now = new Date();
		return { night: nightSpan(quietTimes(), now), day: daySpan(quietTimes(), now) };
	});
	/** Newest first. */
	morning = $derived(finishedIn(timeline.all, this.#spans.night));
	evening = $derived(finishedIn(timeline.all, this.#spans.day));
	/** The day the evening summary is about. */
	day = $derived(this.#spans.day.from);
	/** Planned for today, soonest first. */
	today = $derived.by(() => {
		void nav.dayPart;
		return dueToday(planned['./next.svelte.ts']?.nextUp.cards ?? [], new Date());
	});
	/** Names what could not be read for `today`; the rest still shows. */
	todayError = $derived(planned['./next.svelte.ts']?.nextUp.error ?? null);
	/** Chats with a stored question nobody has answered yet. */
	questions = $derived(timeline.all.filter((c) => c.state === 'needs_you' && !!c.question));
}
export const myDays = new MyDays();
