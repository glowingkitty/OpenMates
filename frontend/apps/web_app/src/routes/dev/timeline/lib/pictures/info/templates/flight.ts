/** One journey by plane, and what the others cost. */
import { clock, day, money, number, place, records, text, type Content } from '../../results/fields';
import { defineTemplate, type Filled } from '../template';
import type { Band, InfoBase } from '../types';

export interface FlightInfo extends InfoBase {
	template: 'flight';
	/** `day` stands below the time: "14 April", "next morning". `time` is "10:00". */
	from: { name: string; time: string; day?: string };
	to: { name: string; time: string; day?: string };
	price?: string;
	/** "15 hours 20, one stop" */
	way?: string;
	stops?: string[];
}

/** The few words of its own that the picture adds (English like the prototype). */
const W = {
	stops: (n: number): string => (n <= 0 ? 'no stop' : n === 1 ? 'one stop' : `${n} stops`),
	prices: 'What each one costs'
} as const;

/** How many results the large picture has room for. */
const MOST = 5;

/** Left out when there is nothing in it. */
const band = (all: Band[]): Band[] | undefined => (all.length ? all : undefined);

const planes = new Set(['airplane', 'plane', 'flight']);

/** All stations of the first journey: where it starts, changes and ends. */
function stations(c: Content): { name: string; time: string }[] {
	const leg = records(c.legs)[0];
	const parts = records(leg?.segments ?? c.segments);
	for (let i = 0; !leg && text(c, `legs_0_segments_${i}_departure_station`); i++)
		parts.push(Object.fromEntries(['departure_station', 'departure_time', 'arrival_station', 'arrival_time'].map((key) => [key, c[`legs_0_segments_${i}_${key}`]])));
	const last = parts.at(-1);
	const ends = {
		from: { name: text(c, 'origin', 'legs_0_origin') || text(leg ?? {}, 'origin'), time: text(c, 'departure', 'legs_0_departure') || text(leg ?? {}, 'departure') },
		to: { name: text(c, 'destination', 'legs_0_destination') || text(leg ?? {}, 'destination'), time: text(c, 'arrival', 'legs_0_arrival') || text(leg ?? {}, 'arrival') }
	};
	const first = ends.from.name && ends.from.time ? ends.from : { name: text(parts[0] ?? {}, 'departure_station'), time: text(parts[0] ?? {}, 'departure_time') };
	const end = ends.to.name && ends.to.time ? ends.to : { name: text(last ?? {}, 'arrival_station'), time: text(last ?? {}, 'arrival_time') };
	const changes = parts.slice(1).map((p) => ({ name: text(p, 'departure_station'), time: '' })).filter((s) => s.name);
	return [first, ...changes, end];
}

const fare = (c: Content): number | undefined => number(c, 'total_price', 'price');
const airline = (c: Content): string => {
	const carriers = c.carriers;
	const first = Array.isArray(carriers) ? carriers[0] : typeof carriers === 'string' ? carriers.split('|')[0] : undefined;
	return typeof first === 'string' ? first.trim() : text(c, 'legs_0_segments_0_carrier') || text(records(records(c.legs)[0]?.segments)[0] ?? {}, 'carrier');
};

function flightOf(found: Content[], locale?: string): Filled<FlightInfo> | undefined {
	const list = found.filter((c) => planes.has(text(c, 'transport', 'transport_method').toLowerCase()) || !text(c, 'transport', 'transport_method'));
	const c = list[0];
	if (!c) return undefined;
	const way = stations(c);
	const [from, to] = [way[0], way[way.length - 1]];
	if (!from.name || !to.name || !clock(from.time) || !clock(to.time)) return undefined;
	const changes = number(c, 'stops') ?? way.length - 2;
	const currency = text(c, 'currency');
	const compared = list.filter((o) => fare(o) !== undefined && text(o, 'currency') === currency && airline(o)).slice(0, MOST);
	const cheapest = Math.min(...compared.map((o) => fare(o) ?? Infinity));
	const picture: FlightInfo = {
		template: 'flight',
		from: { name: place(from.name), time: clock(from.time), day: day(from.time, locale) },
		to: { name: place(to.name), time: clock(to.time), day: day(to.time, locale) },
		price: money(fare(c), currency, locale) || undefined,
		way: [text(c, 'duration', 'legs_0_duration') || text(records(c.legs)[0] ?? {}, 'duration'), W.stops(changes)].filter(Boolean).join(', '),
		stops: way.slice(1, -1).map((s) => place(s.name)),
		more: band(
			currency && compared.length > 1
				? [{
						kind: 'bars',
						title: W.prices,
						items: compared.map((o) => {
							const v = fare(o) ?? 0;
							const at = clock(stations(o)[0].time);
							return { name: at ? `${airline(o)}, ${at}` : airline(o), text: money(v, currency, locale), v, best: v === cheapest };
						})
					}]
				: []
		)
	};
	return { picture, shown: [...new Set([c, ...(currency && compared.length > 1 ? compared : [])])] };
}

export default defineTemplate<FlightInfo>({
	name: 'flight',
	theme: { main: 'rose', contrast: 'sea', a: 'day', b: 'dusk', c: 'sun', d: 'leaf' },
	results: ['travel:search_connections', 'travel-connection'],
	fill: flightOf
});
