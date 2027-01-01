/**
 * One event as the pages show it (drawings l31 and l32). Days and times are those at the event, as
 * the current app reads them. Pure; an event without a title gives nothing.
 */
import {
	eventCalendarBadge, eventResultSourceUrl, formatEventResultTime, formatEventVenueAddress, isEventDateOnly, normalizeEventResult,
	validEventCoordinates, type EventResult
} from '@openmates/ui/src/components/embeds/events/eventResult';
import { money, type Content } from '../pictures/results/fields';
import { S } from './strings';

export interface EventLook {
	title: string;
	/** Day it starts, "2026-12-26"; '' when it is not known. */
	day: string;
	lastDay: string;
	starts: string;
	ends: string;
	price: string;
	/** Whether it has to be paid for; undefined when that is not stored. */
	paid?: boolean;
	online: boolean;
	venue: string;
	city: string;
	address: string;
	organiser: string;
	going?: number;
	description: string;
	href: string;
	at?: { lat: number; lon: number };
}

function dayOf(value: string | undefined, zone: string | undefined): string {
	const { date, timezone } = eventCalendarBadge(value, zone);
	if (!date) return '';
	return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(date));
}

function priceOf({ fee, is_paid: paid }: EventResult, locale?: string): string {
	if (paid === false) return S.free;
	return money(fee?.amount, fee?.currency?.toUpperCase() ?? '', locale);
}

export function eventOf(content: Content, locale?: string): EventLook | null {
	const e = normalizeEventResult(content);
	const title = e.title?.trim();
	if (!title) return null;
	const online = e.event_type === 'ONLINE' || e.online === true;
	const day = dayOf(e.date_start, e.timezone);
	return {
		title,
		day,
		lastDay: dayOf(e.date_end, e.timezone) || day,
		starts: formatEventResultTime(e.date_start, e.timezone, locale),
		ends: isEventDateOnly(e.date_start) ? '' : formatEventResultTime(e.date_end, e.timezone, locale),
		price: priceOf(e, locale),
		paid: e.is_paid ?? (e.fee?.amount ? true : undefined),
		online,
		venue: online ? S.online : (e.venue?.name ?? ''),
		city: online ? '' : (e.venue?.city ?? ''),
		address: online ? '' : formatEventVenueAddress(e.venue).replaceAll('\n', ', '),
		organiser: e.organizer?.name ?? '',
		going: e.rsvp_count,
		description: e.description ?? '',
		href: eventResultSourceUrl(e.url) ?? '',
		at: online ? undefined : validEventCoordinates(e.venue?.lat, e.venue?.lon)
	};
}

const written = (day: string, how: Intl.DateTimeFormatOptions, locale?: string): string =>
	day ? new Intl.DateTimeFormat(locale, { ...how, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`)) : '';

/** "Saturday, 26 December, 20:00 – 22:00"; with the year when it is not this year's. */
export function whenOf(e: EventLook, thisYear: number, locale?: string): string {
	const year = [e.day, e.lastDay].some((day) => day && Number(day.slice(0, 4)) !== thisYear) ? ({ year: 'numeric' } as const) : {};
	const name = (day: string): string => written(day, { weekday: 'long', day: 'numeric', month: 'long', ...year }, locale);
	const [first, last] = [name(e.day), name(e.lastDay)];
	if (e.lastDay <= e.day) return [first, [e.starts, e.ends].filter(Boolean).join(' – ')].filter(Boolean).join(', ');
	return [[first, e.starts], [last, e.ends]].map((end) => end.filter(Boolean).join(', ')).join(' – ');
}

const WEEK = 7 * 86_400_000;

/** In a list: "Saturday" says enough when everything is within one week, otherwise the date. */
export function shortDay(e: EventLook, all: EventLook[], locale?: string): string {
	const days = all.flatMap((one) => (one.day ? [Date.parse(one.day)] : []));
	const week = Math.max(...days) - Math.min(...days) < WEEK;
	return written(e.day, week ? { weekday: 'long' } : { weekday: 'short', day: 'numeric', month: 'short' }, locale);
}
