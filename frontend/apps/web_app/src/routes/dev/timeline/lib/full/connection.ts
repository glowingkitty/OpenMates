/**
 * One line of the list of connections (drawing of 26 Dec, `.trl`): when it leaves and arrives, how
 * long it takes, the changes and the price. Times are the ones on the board at the station. Pure;
 * a connection without its times gives no line.
 */
import { extractTravelFare, formatTravelFare, getTravelFareAmount, type TravelFareSource } from '@openmates/ui/src/components/embeds/travel/fareDisplay';
import { clock, isContent, money, number, place, text, type Content } from '../pictures/results/fields';
import { S as STEP } from '../chat/stepStrings';
import { S } from './strings';

export interface Connection {
	/** Undefined when it is stored inside its search. */
	embedId?: string;
	type?: string;
	from: string;
	to: string;
	/** Day it leaves, "2026-12-26". */
	date: string;
	leaves: string;
	arrives: string;
	/** Whether the sun is up there; undefined when that is not stored. */
	leavesByDay?: boolean;
	arrivesByDay?: boolean;
	/** Arrives on a later day. */
	overnight: boolean;
	minutes: number;
	detail: string;
	/** Something the person has to know before taking it. */
	warning: string;
	price: string;
}

/** Entry `n` of a list, stored as a list or flattened ("legs_0_origin"). */
function part(c: Content, field: string, n: number): Content | null {
	const list = c[field];
	if (Array.isArray(list)) return isContent(list[n]) ? list[n] : null;
	const start = `${field}_${n}_`;
	const own = Object.entries(c).filter(([key]) => key.startsWith(start));
	return own.length ? Object.fromEntries(own.map(([key, value]) => [key.slice(start.length), value])) : null;
}

export function parts(c: Content, field: string): Content[] {
	const all: Content[] = [];
	for (let one = part(c, field, 0); one; one = part(c, field, all.length)) all.push(one);
	return all;
}

/** "1h 49m" -> 109; 0 when it is written in another way. */
export function minutesOf(words: string): number {
	const m = /^(?:(\d+)\s*d)?\s*(?:(\d+)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?$/i.exec(words.trim());
	return m ? Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

export const lasting = (minutes: number): string => (minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`);

/** "07:38" -> "7:38", as drawn. */
export const hour = (time: string): string => time.replace(/^0(?=\d)/, '');

export const byDay = (segment: Content | undefined, field: string): boolean | undefined => {
	const value = segment?.[field];
	return typeof value === 'boolean' ? value : undefined;
};

function priceOf(c: Content, locale?: string): string {
	const source: TravelFareSource = {
		fare: extractTravelFare(c),
		total_price: number(c, 'total_price'),
		price: number(c, 'price'),
		currency: text(c, 'currency'),
		fare_is_partial: c.fare_is_partial === true
	};
	const amount = getTravelFareAmount(source);
	const part = source.fare?.is_partial || source.fare_is_partial || source.fare?.confidence === 'partial';
	const plain = amount === null || part ? '' : money(amount, source.fare?.currency || source.currency || '', locale);
	// A part of the price or a pass is named as in the connection itself.
	return plain || formatTravelFare(source);
}

export function connectionOf(c: Content, locale?: string): Connection | null {
	const legs = parts(c, 'legs');
	const way = legs[0] ?? c;
	const leaving = text(way, 'departure') || text(c, 'departure');
	const arriving = text(way, 'arrival') || text(c, 'arrival');
	const [leaves, arrives] = [clock(leaving), clock(arriving)];
	if (!leaves || !arrives) return null;
	const rides = parts(way, 'segments');
	const minutes = minutesOf(text(way, 'duration') || text(c, 'duration'));
	const stops = number(way, 'stops') ?? number(c, 'stops');
	const late = number(way, 'arrival_delay_minutes') ?? number(rides.at(-1) ?? {}, 'arrival_delay_minutes') ?? 0;
	const cancelled = legs.some((leg) => parts(leg, 'segments').some((ride) => ride.cancelled === true));
	const more = legs.length < 2 ? '' : text(c, 'trip_type') === 'round_trip' ? S.andBack : S.andMore;
	return {
		from: place(text(way, 'origin') || text(c, 'origin')),
		to: place(text(way, 'destination') || text(c, 'destination')),
		date: leaving.slice(0, 10),
		leaves: hour(leaves),
		arrives: hour(arrives),
		leavesByDay: byDay(rides[0], 'departure_is_daytime'),
		arrivesByDay: byDay(rides.at(-1), 'arrival_is_daytime'),
		overnight: arriving.slice(0, 10) > leaving.slice(0, 10),
		minutes,
		detail: [minutes ? lasting(minutes) : '', stops === undefined ? '' : stops === 0 ? STEP.direct : STEP.changes(stops), more].filter(Boolean).join(', '),
		warning: cancelled ? S.cancelled : late > 0 ? S.late(late) : '',
		price: priceOf(c, locale)
	};
}

/** "Saturday, 26 December": the day at the station. */
export function longDay(date: string, locale?: string): string {
	const day = new Date(`${date}T00:00:00Z`);
	if (Number.isNaN(day.getTime())) return '';
	return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(day);
}
