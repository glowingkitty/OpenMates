/** Where the parts of a day stand in the chart of a timetable: from when to when, and in which lane. */
export interface Slot {
	/** Index of the item. */
	at: number;
	/** Minutes from the start of the chart. */
	from: number;
	to: number;
	lane: number;
	/** Lanes next to each other at this time, so a lone item takes the whole width. */
	lanes: number;
}
export interface Lanes {
	/** Minute of the day at which the chart starts, and how many minutes it shows. */
	start: number;
	length: number;
	slots: Slot[];
	/** Lines of the chart, in minutes of the day. */
	hours: number[];
}

const MOST_LANES = 4;
const MOST_MINUTES = 8 * 60;

/** "9:30" -> 570; undefined for anything else. */
export function minutes(clock: string | undefined): number | undefined {
	const m = /^(\d{1,2}):(\d\d)$/.exec(clock ?? '');
	const value = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
	return value < 24 * 60 && Number(m?.[2]) < 60 ? value : undefined;
}

export const clockOf = (minute: number): string => `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}`;

/**
 * Undefined when a chart would say something that is not known (an end is missing, several days) or
 * would be too small to read; the items are then listed.
 */
export function lanesOf(items: { day?: string; start?: string; end?: string }[]): Lanes | undefined {
	if (items.length < 2 || new Set(items.map((item) => item.day ?? '')).size > 1) return undefined;
	const times: { at: number; from: number; to: number }[] = [];
	for (const [at, item] of items.entries()) {
		const [from, to] = [minutes(item.start), minutes(item.end)];
		if (from === undefined || to === undefined || to <= from) return undefined;
		times.push({ at, from, to });
	}
	times.sort((a, b) => a.from - b.from || a.to - b.to);
	const start = Math.floor(times[0].from / 30) * 30;
	const end = Math.ceil(Math.max(...times.map((t) => t.to)) / 30) * 30;
	if (end - start > MOST_MINUTES) return undefined;

	const slots: Slot[] = [];
	let group: Slot[] = [];
	let groupEnd = -1;
	const close = () => {
		const lanes = Math.max(...group.map((slot) => slot.lane)) + 1;
		for (const slot of group) slot.lanes = lanes;
		slots.push(...group);
		group = [];
	};
	for (const { at, from, to } of times) {
		if (group.length && from >= groupEnd) close();
		const taken = new Set(group.filter((slot) => slot.to > from - start).map((slot) => slot.lane));
		let lane = 0;
		while (taken.has(lane)) lane += 1;
		if (lane >= MOST_LANES) return undefined;
		group.push({ at, from: from - start, to: to - start, lane, lanes: 1 });
		groupEnd = Math.max(groupEnd, to);
	}
	close();
	const step = end - start <= 150 ? 30 : end - start <= 300 ? 60 : 120;
	const hours: number[] = [];
	for (let minute = Math.ceil(start / step) * step; minute < end; minute += step) hours.push(minute);
	return { start, length: end - start, slots, hours };
}
