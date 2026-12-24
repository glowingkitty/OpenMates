/** English wording of the Tasks area, as in the prototype. */
export const S = {
	todo: 'To do',
	loading: 'Loading your tasks…',
	noTasks: 'No tasks yet',
	doing: 'Doing',
	done: 'Done',
	doneToday: 'Done today',
	showEarlier: 'Show earlier',
	onlyToday: 'Only today',
	needsYou: 'Needs you',
	project: 'Project',
	date: 'Date',
	noDate: 'No date',
	details: 'Details',
	noDetails: 'No details yet',
	chat: 'Chat',
	title: 'Title',
	today: 'Today',
	tomorrow: 'Tomorrow'
} as const;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
	'January', 'February', 'March', 'April', 'May', 'June',
	'July', 'August', 'September', 'October', 'November', 'December'
];

/** Due date (seconds) in plain words: Today, Tomorrow, weekday within 6 days, else "5 January". */
export function dueWords(dueAtSeconds: number | null, now: Date = new Date()): string {
	if (!dueAtSeconds) return '';
	const due = new Date(dueAtSeconds * 1000);
	const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	const days = Math.round((start(due) - start(now)) / 86400000);
	if (days === 0) return S.today;
	if (days === 1) return S.tomorrow;
	if (days > 1 && days <= 6) return WEEKDAYS[due.getDay()];
	return `${due.getDate()} ${MONTHS[due.getMonth()]}`;
}

/** True when the timestamp (seconds) lies on today's local date. */
export function isToday(seconds: number, now: Date = new Date()): boolean {
	const d = new Date(seconds * 1000);
	return d.toDateString() === now.toDateString();
}
