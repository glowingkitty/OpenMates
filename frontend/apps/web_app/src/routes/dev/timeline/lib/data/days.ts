/**
 * Day keys and day labels of the timeline, in the prototype's wording: "Today", "Yesterday",
 * the weekday within the last week ("Monday"), else the date ("Fri, 13 November").
 * The rail list uses the long form ("Today, 24 December", "Mon, 21 December").
 */

const pad = (n: number): string => String(n).padStart(2, '0');

/** Local calendar day, sortable: "2026-12-24". */
export function dayKeyOf(time: number): string {
	const d = new Date(time);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local calendar month, sortable: "2026-12". */
export function monthKeyOf(time: number): string {
	const d = new Date(time);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function daysAgo(time: number, now = Date.now()): number {
	const a = new Date(time);
	const b = new Date(now);
	const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	return Math.round((start(b) - start(a)) / 86_400_000);
}

const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });
const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });
const DAY_MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const WEEKDAY_SHORT = new Intl.DateTimeFormat('en-GB', { weekday: 'short' });
const MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long' });
const MONTH_YEAR = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

const sameYear = (time: number): boolean => new Date(time).getFullYear() === new Date().getFullYear();
/** "Mon, 21 December" (Intl puts no comma after the weekday in en-GB; the prototype has one). */
const shortDate = (time: number): string => {
	const d = new Date(time);
	const wd = WEEKDAY_SHORT.format(d);
	const rest = (sameYear(time) ? DAY_MONTH : DAY_MONTH_YEAR).format(d);
	return `${wd}, ${rest}`;
};

/** Heading of a day group on the timeline. */
export function dayLabel(time: number): string {
	const n = daysAgo(time);
	if (n === 0) return 'Today';
	if (n === 1) return 'Yesterday';
	if (n > 1 && n < 7) return WEEKDAY.format(new Date(time));
	return shortDate(time);
}

/** Day line in the rail list: "Today, 24 December", "Yesterday, 23 December", "Mon, 21 December". */
export function dayLongLabel(time: number): string {
	const n = daysAgo(time);
	const dm = DAY_MONTH.format(new Date(time));
	if (n === 0) return `Today, ${dm}`;
	if (n === 1) return `Yesterday, ${dm}`;
	return shortDate(time);
}

/** "December", or "November 2025" for another year. */
export function monthLabel(time: number): string {
	return (sameYear(time) ? MONTH : MONTH_YEAR).format(new Date(time));
}

/** "17:10" */
export function clockLabel(time: number): string {
	return TIME.format(new Date(time));
}
