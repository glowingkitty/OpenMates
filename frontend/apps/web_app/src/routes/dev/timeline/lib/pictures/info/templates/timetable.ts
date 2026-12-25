/** What happens when, one day or several. */
import { clock, day, isContent, text, type Content } from '../../results/fields';
import { defineTemplate, type Filled } from '../template';
import type { InfoBase } from '../types';

export interface TimetableInfo extends InfoBase {
	template: 'timetable';
	place?: string;
	/** Set largest: "27–30" or "11:00". */
	when: string;
	/** "December 2026" */
	whenText?: string;
	title?: string;
	emoji?: string;
	itemsTitle?: string;
	/** `day` when the items are on several days. Times are "11:30". */
	items: { day?: string; start?: string; end?: string; title: string; place?: string }[];
	/** Below the chart, when items overlap. */
	note?: string;
}

/** The few words of its own that the picture adds (English like the prototype). */
const W = {
	until: (day: string): string => `to ${day}`,
	events: (n: number): string => `${n} dates`
} as const;

/** How many results the large picture has room for. */
const MOST = 8;

function timetableOf(found: Content[], locale?: string): Filled<TimetableInfo> | undefined {
	const at = (c: Content, end = false) => (end ? text(c, 'date_end', 'end_date') : text(c, 'date_start', 'start_date', 'dateTime', 'date'));
	const venue = (c: Content, key: string) => (isContent(c.venue) ? text(c.venue, key) : text(c, `venue_${key}`));
	const events = found
		.filter((c) => text(c, 'title', 'name') && day(at(c), locale))
		.slice(0, MOST)
		.sort((a, b) => at(a).slice(0, 16).localeCompare(at(b).slice(0, 16)));
	if (!events.length) return undefined;
	const days = [...new Set(events.map((c) => at(c).slice(0, 10)))];
	const cities = [...new Set(events.map((c) => venue(c, 'city')).filter(Boolean))];
	const [first, last] = [day(days[0], locale), day(days[days.length - 1], locale)];
	const picture: TimetableInfo = {
		template: 'timetable',
		place: cities.length === 1 ? cities[0] : undefined,
		when: first,
		whenText: days.length > 1 ? W.until(last) : undefined,
		title: events.length === 1 ? text(events[0], 'title', 'name') : W.events(events.length),
		items: events.map((c) => {
			const sameDay = at(c, true).slice(0, 10) === at(c).slice(0, 10);
			return {
				day: days.length > 1 ? day(at(c), locale) : undefined,
				start: clock(at(c)) || undefined,
				end: (sameDay && clock(at(c, true))) || undefined,
				title: text(c, 'title', 'name'),
				place: venue(c, 'name') || undefined
			};
		})
	};
	return { picture, shown: events };
}

export default defineTemplate<TimetableInfo>({
	name: 'timetable',
	theme: { main: 'violet', contrast: 'magenta', a: 'pink', b: 'mint', c: 'lilac', d: 'peach' },
	results: ['events:search', 'events-event'],
	fill: timetableOf
});
