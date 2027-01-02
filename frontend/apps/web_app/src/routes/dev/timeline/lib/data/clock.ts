/**
 * A time of day as the design writes it, "7:00" and "18:30": one place for the cards of "Next" and
 * the pages of workflows, so that both say the same.
 */

/** The time at `at` on this device, or in `zone`. */
export function clock(at: number, zone?: string): string {
	const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', hour: 'numeric', minute: '2-digit' }).formatToParts(new Date(at));
	const shown = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
	return `${Number(shown('hour'))}:${shown('minute').padStart(2, '0')}`;
}
