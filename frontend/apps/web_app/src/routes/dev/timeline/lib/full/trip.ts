/**
 * One connection in full (drawings l23 and l24): its rides with the board times at each station, the
 * changes between them, and what is worth knowing before taking it. Pure; only what is stored.
 */
import {
	extractRouteComposition, extractTravelFare, extractTravelTickets, formatFareCoverage, formatRouteSavings, formatTicketPrice
} from '@openmates/ui/src/components/embeds/travel/fareDisplay';
import { countryCodeToFlag } from '@openmates/ui/src/utils/countryFlag';
import { clock, isContent, number, place, records, text, type Content } from '../pictures/results/fields';
import { S as STEP } from '../chat/stepStrings';
import { byDay, connectionOf, hour, lasting, longDay, minutesOf, parts, type Connection } from './connection';
import { S } from './strings';

export interface Point {
	lat: number;
	lon: number;
}

export interface Stop {
	time: string;
	/** The planned time, when another one applies now. */
	planned: string;
	byDay?: boolean;
	station: string;
	platform: string;
	/** Another platform than planned. */
	moved: boolean;
	delay: string;
	late: boolean;
	at?: Point;
}

export interface Ride {
	from: Stop;
	to: Stop;
	words: string;
	logo: string;
	cancelled: boolean;
	notes: string[];
	flies: boolean;
}

export interface Change {
	lasts: string;
	words: string;
	overnight: boolean;
	notes: string[];
	warning: string;
	/** What there is at the station, and who says so. */
	nearby: string[];
	nearbyFrom: string;
}

export interface Leg {
	/** Named only when there are several. */
	name: string;
	rides: Ride[];
	/** `changes[n]` lies between ride n and the next one. */
	changes: Change[];
}

export interface Ticket {
	route: string;
	times: string;
	price: string;
	href: string;
	book: string;
}

export interface Trip {
	line: Connection;
	day: string;
	legs: Leg[];
	way: string;
	priceNote: string;
	tickets: Ticket[];
	ticketNotes: string[];
	notes: string[];
	/** Where an airplane really flew. */
	track: Point[];
	href: string;
	seller: string;
}

const webPage = (url: string): string => (/^https?:\/\//i.test(url) && URL.canParse(url) ? url : '');

/** A list of words, stored as a list or joined with "|". */
function words(value: unknown): string[] {
	const all = typeof value === 'string' ? value.split('|') : Array.isArray(value) ? value : [];
	return all.filter((one): one is string => typeof one === 'string' && one.trim() !== '');
}

function stop(ride: Content, side: 'departure' | 'arrival'): Stop {
	const planned = hour(clock(text(ride, `${side}_time`)));
	const time = hour(clock(text(ride, `actual_${side}_time`))) || planned;
	const delay = number(ride, `${side}_delay_minutes`);
	const [lat, lon] = [number(ride, `${side}_latitude`), number(ride, `${side}_longitude`)];
	return {
		time,
		planned: time === planned ? '' : planned,
		byDay: byDay(ride, `${side}_is_daytime`),
		station: [countryCodeToFlag(text(ride, `${side}_country_code`)), place(text(ride, `${side}_station`))].filter(Boolean).join(' '),
		platform: text(ride, `${side}_platform`) || String(number(ride, `${side}_platform`) ?? ''),
		moved: ride[`${side}_platform_changed`] === true,
		delay: delay === undefined ? '' : delay > 0 ? S.late(delay) : delay < 0 ? S.early(-delay) : S.onTime,
		late: (delay ?? 0) > 0,
		at: lat === undefined || lon === undefined ? undefined : { lat, lon }
	};
}

const lasts = (c: Content): string => {
	const minutes = minutesOf(text(c, 'duration')) || number(c, 'duration_minutes');
	return minutes ? lasting(minutes) : text(c, 'duration');
};

function rideOf(c: Content): Ride {
	const mode = text(c, 'mode').toLowerCase();
	const coverage = formatFareCoverage(text(c, 'fare_coverage'));
	return {
		from: stop(c, 'departure'),
		to: stop(c, 'arrival'),
		words: [text(c, 'carrier'), text(c, 'number') || text(c, 'line'), lasts(c)].filter(Boolean).join(', '),
		logo: webPage(text(c, 'airline_logo')),
		cancelled: c.cancelled === true,
		notes: [text(c, 'airplane'), ...words(c.realtime_notes).slice(0, 2), coverage].filter(Boolean),
		flies: mode === 'airplane' || mode === 'flight'
	};
}

const NEARBY: [key: string, name: string][] = [['food_drink', S.foodAndDrinks], ['shops', S.shops], ['toilets', S.toilets]];

function changeOf(c: Content, before: Ride): Change {
	const amenities = isContent(c.amenities) ? c.amenities : {};
	const groups = isContent(amenities.groups) ? amenities.groups : null;
	const at = place(text(c, 'airport')) || before.to.station;
	const other = (isContent(c.station_change) ? text(c.station_change, 'to') : '') || text(c, 'station_change_to');
	const overnight = c.overnight === true;
	const time = lasts(c);
	return {
		lasts: time,
		words: overnight ? S.overnightIn(at) : time ? S.toChangeIn(at) : S.changeIn(at),
		overnight,
		notes: [c.separate_tickets === true ? S.separateTickets : '', other ? S.changeStopTo(other) : ''].filter(Boolean),
		warning: c.meets_min_transfer === false ? S.shortChange : '',
		nearby: groups
			? NEARBY.map(([key, name]) => {
					const group = isContent(groups[key]) ? groups[key] : {};
					const count = number(group, 'count') ?? 0;
					return `${text(group, 'label') || name}: ${count > 0 ? count : (text(group, 'status') || S.unknown).replace(/_/g, ' ')}`;
				})
			: [],
		nearbyFrom: groups ? text(amenities, 'data_source', 'provider') : ''
	};
}

/** A leg stored without its rides is shown as one ride from end to end. */
function legOf(c: Content, n: number, count: number, both: boolean, locale?: string): Leg {
	const stored = parts(c, 'segments');
	const whole = { ...c, departure_time: c.departure, arrival_time: c.arrival, departure_station: c.origin, arrival_station: c.destination };
	const rides = (stored.length ? stored : [whole]).map(rideOf);
	const between = parts(c, 'layovers');
	const name = both ? (n ? S.wayBack : S.wayThere) : S.trip(n + 1);
	return {
		name: count > 1 ? [name, longDay(text(c, 'departure').slice(0, 10), locale)].filter(Boolean).join(', ') : '',
		rides,
		changes: rides.slice(0, -1).map((ride, i) => changeOf(between[i] ?? {}, ride))
	};
}

function qualityOf(c: Content): string {
	const q = isContent(c.transfer_quality)
		? c.transfer_quality
		: Object.fromEntries(Object.entries(c).flatMap(([key, value]) => (key.startsWith('transfer_quality_') ? [[key.slice(17), value]] : [])));
	if (q.has_transfers !== true && q.has_transfers !== 'true') return '';
	const [least, short, unknown] = [number(q, 'min_transfer_minutes'), number(q, 'short_transfer_count') ?? 0, number(q, 'unknown_transfer_count') ?? 0];
	return [least === undefined ? '' : S.leastChange(least), short > 0 ? S.shortChanges(short) : '', unknown > 0 ? S.unknownChanges(unknown) : ''].filter(Boolean).join(', ');
}

function optimisedOf(c: Content): string {
	const o = isContent(c.optimization) ? c.optimization : {};
	if (text(o, 'optimized_by') !== 'openmates') return '';
	const [from, to] = [text(o, 'original_transfer_station'), text(o, 'optimized_transfer_station')];
	return [text(o, 'badge') || S.optimised, to ? (from ? S.changeMoved(from, to) : S.changeFixed(to)) : S.putTogether].join(': ');
}

function co2Of(c: Content): string {
	const kg = number(c, 'co2_kg');
	const more = number(c, 'co2_difference_percent');
	return kg === undefined ? '' : S.co2(kg) + (more === undefined ? '' : S.co2Than(more));
}

function dayOf(leaving: string, arriving: string, overnight: boolean, locale?: string): string {
	const [first, last] = [longDay(leaving.slice(0, 10), locale), longDay(arriving.slice(0, 10), locale)];
	if (!overnight || !first || !last) return first;
	const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${leaving.slice(0, 10)}T00:00:00Z`));
	return S.journey(weekday, last);
}

/** Null without times: the current app's view stays. */
export function tripOf(c: Content, locale?: string): Trip | null {
	const line = connectionOf(c, locale);
	if (!line) return null;
	const stored = parts(c, 'legs');
	const legs = stored.length ? stored : [c];
	const kind = text(c, 'trip_type');
	const fare = extractTravelFare(c);
	const tickets = extractTravelTickets(c);
	const made = extractRouteComposition(c);
	const seats = number(c, 'bookable_seats') ?? 0;
	const travelClass = text(parts(legs[0], 'segments')[0] ?? {}, 'travel_class');
	const href = webPage(text(c, 'booking_url'));
	return {
		line,
		day: dayOf(text(legs[0], 'departure') || text(c, 'departure'), text(legs[0], 'arrival') || text(c, 'arrival'), line.overnight, locale),
		legs: legs.map((leg, n) => legOf(leg, n, legs.length, kind === 'round_trip', locale)),
		way: kind === 'round_trip' ? S.roundTrip : kind === 'multi_city' ? S.severalTrips : S.oneWay,
		priceNote: fare?.summary && fare.confidence !== 'confirmed' ? fare.summary : '',
		tickets:
			tickets.length < 2
				? []
				: tickets.map((t) => ({
						route: t.route,
						times: t.departure && t.arrival ? S.journey(hour(clock(t.departure)), hour(clock(t.arrival))) : '',
						price: formatTicketPrice(t),
						href: webPage(t.bookingUrl ?? ''),
						book: t.bookingProvider ? S.bookOn(t.bookingProvider) : S.book
					})),
		ticketNotes:
			tickets.length < 2
				? []
				: [formatRouteSavings(made), made ? S.ownTickets(made.hub, made.transferMinutes) : ''].filter(Boolean),
		notes: [
			travelClass ? S.travelClass(travelClass) : '', optimisedOf(c), qualityOf(c), seats > 0 ? S.seatsLeft(seats) : '',
			text(c, 'last_ticketing_date') ? S.bookBy(text(c, 'last_ticketing_date')) : '', co2Of(c)
		].filter(Boolean),
		track: records(isContent(c.flight_track) ? c.flight_track.tracks : []).flatMap((p) => {
			const [lat, lon] = [number(p, 'lat'), number(p, 'lon')];
			return lat === undefined || lon === undefined ? [] : [{ lat, lon }];
		}),
		href,
		seller: text(c, 'booking_provider') || (href ? new URL(href).hostname.replace(/^www\./, '') : '')
	};
}

/** The line an airplane takes over the globe, which is bent on a flat map. */
function overTheGlobe(a: Point, b: Point, steps = 48): Point[] {
	const rad = Math.PI / 180;
	const ball = ({ lat, lon }: Point): number[] => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
	const [from, to] = [ball(a), ball(b)];
	const angle = Math.acos(Math.min(1, Math.max(-1, from.reduce((sum, v, i) => sum + v * to[i], 0))));
	if (angle < 0.0001) return [a, b];
	return Array.from({ length: steps + 1 }, (_, n) => {
		const [x, y, z] = from.map((v, i) => (Math.sin((1 - n / steps) * angle) * v + Math.sin((n / steps) * angle) * to[i]) / Math.sin(angle));
		return { lat: Math.atan2(z, Math.hypot(x, y)) / rad, lon: Math.atan2(y, x) / rad };
	});
}

/** The lines on the map: where the airplane flew, else from station to station. */
export function linesOf(trip: Trip): Point[][] {
	if (trip.track.length > 1) return [trip.track];
	return trip.legs.flatMap((leg) =>
		leg.rides.flatMap(({ from, to, flies }) => (from.at && to.at ? [flies ? overTheGlobe(from.at, to.at) : [from.at, to.at]] : []))
	);
}

/** Changes in words for the fact: "Direct" or how many. */
export const changesOf = (trip: Trip): [value: string, name: string] => {
	const n = trip.legs[0].changes.length;
	return n ? [String(n), STEP.changes(n).replace(/^\d+ /, '').replace(/^./, (c) => c.toUpperCase())] : [S.direct, S.changes];
};
