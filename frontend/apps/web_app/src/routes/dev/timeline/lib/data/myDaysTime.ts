/**
 * Which night and which day the two summaries are about, from the quiet hours of this device.
 * Night: from the last start of the quiet hours to the end that follows it. Day: from the last
 * end of the quiet hours to the start that follows it. Local time, also over a clock change.
 */
import type { TimelineCard } from '../core/types';

export interface QuietTimes {
	/** "22:30" */
	start: string;
	/** "7:30" */
	end: string;
}
/** From `from` up to, but not including, `to`; in ms. */
export interface Span {
	from: number;
	to: number;
}

function at(clock: string, day: Date, plusDays = 0): number {
	const [hours, minutes] = clock.split(':').map(Number);
	return new Date(day.getFullYear(), day.getMonth(), day.getDate() + plusDays, hours, minutes).getTime();
}

const latest = (clock: string, now: Date): number =>
	at(clock, now) <= now.getTime() ? at(clock, now) : at(clock, now, -1);

function following(clock: string, after: number): number {
	const day = new Date(after);
	return at(clock, day) > after ? at(clock, day) : at(clock, day, 1);
}

export function nightSpan(quiet: QuietTimes, now: Date): Span {
	const from = latest(quiet.start, now);
	return { from, to: following(quiet.end, from) };
}

export function daySpan(quiet: QuietTimes, now: Date): Span {
	const from = latest(quiet.end, now);
	return { from, to: following(quiet.start, from) };
}

/** The finished chats of that time, in the order they are given (the timeline's: newest first). */
export function finishedIn(cards: TimelineCard[], span: Span): TimelineCard[] {
	return cards.filter((c) => c.source === 'chat' && c.state === 'done' && c.time >= span.from && c.time < span.to);
}

/** The planned cards that are still for today, by this device's calendar day; order kept. */
export function dueToday(cards: readonly TimelineCard[], now: Date): TimelineCard[] {
	const start = new Date(now).setHours(0, 0, 0, 0);
	const end = new Date(start).setHours(24, 0, 0, 0);
	return cards.filter((c) => c.time >= start && c.time < end);
}
