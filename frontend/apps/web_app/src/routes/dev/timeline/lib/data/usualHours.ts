/**
 * The part of the day by this device's clock and the usual hours of the design (22:30 to 7:30).
 * It stands in until quiet hours can be set, and never says `night`: nothing is held back and no
 * night screen covers the timeline before somebody has turned quiet hours on.
 */
import type { DayPart } from '../core/nav.svelte';
import type { QuietTimes } from './myDaysTime';

export const USUAL_TIMES: QuietTimes = { start: '22:30', end: '7:30' };

/** The evening is the time before the usual hours begin, the morning the time after they end. */
const EVENING_MIN = 4 * 60;
const MORNING_MIN = 3 * 60;

function minutesOf(clock: string): number {
	const [hours, minutes] = clock.split(':').map(Number);
	return hours * 60 + minutes;
}

export function usualDayPart(now: Date): DayPart {
	const minute = now.getHours() * 60 + now.getMinutes();
	const start = minutesOf(USUAL_TIMES.start);
	const end = minutesOf(USUAL_TIMES.end);
	// The plain timeline, still dark: it does not turn bright again when the evening ends.
	if (minute >= start || minute < end) return 'awake';
	if (minute >= start - EVENING_MIN) return 'evening';
	return minute < end + MORNING_MIN ? 'morning' : 'day';
}
