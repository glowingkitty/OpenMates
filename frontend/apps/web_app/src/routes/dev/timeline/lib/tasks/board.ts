/**
 * What the Done column of the task board shows: the tasks finished today, and with "Show earlier"
 * all of them. The button is only offered when there is something earlier to show.
 */
import { isToday } from './strings';

export interface DoneColumn<T> {
	/** Tasks to draw in the column. */
	list: T[];
	/** True when a task was finished before today, so "Show earlier" leads to something. */
	hasEarlier: boolean;
	/** True while the earlier ones are shown as well. */
	showsAll: boolean;
}

/** `finishedAt` returns seconds; 0 (a run without a time) counts as earlier. */
export function doneColumn<T>(done: T[], wantsAll: boolean, finishedAt: (item: T) => number, now: Date = new Date()): DoneColumn<T> {
	const today = done.filter((item) => isToday(finishedAt(item), now));
	const hasEarlier = today.length < done.length;
	const showsAll = wantsAll && hasEarlier;
	return { list: showsAll ? done : today, hasEarlier, showsAll };
}

/** "No tasks yet" is only true when no column holds a task, earlier finished ones included. */
export function hasNoTasks(...columns: unknown[][]): boolean {
	return columns.every((column) => column.length === 0);
}
