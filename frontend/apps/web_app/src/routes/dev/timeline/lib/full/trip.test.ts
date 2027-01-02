// contract-test-file: tooling
/** One connection in full: rides, changes, tickets and notes, and nothing that is not stored. */
import { describe, expect, it } from 'vitest';
import { changesOf, linesOf, tripOf } from './trip';

const berlin = { departure_station: 'Berlin Hbf', departure_time: '2026-12-26T22:58:00+01:00', departure_latitude: 52.52, departure_longitude: 13.37 };
const hannover = { arrival_station: 'Hannover Hbf', arrival_time: '2026-12-27T00:38:00+01:00', arrival_latitude: 52.37, arrival_longitude: 9.74 };
const onward = {
	departure_station: 'Hannover Hbf', departure_time: '2026-12-27T04:28:00+01:00', arrival_station: 'Köln Hbf', arrival_time: '2026-12-27T05:46:00+01:00', duration: '1h 18m', carrier: 'Example Rail'
};
const leg = (more: object = {}) => ({
	origin: 'Berlin Hbf', destination: 'Köln Hbf', departure: '2026-12-26T22:58:00+01:00', arrival: '2026-12-27T05:46:00+01:00', duration: '6h 48m', stops: 1,
	segments: [{ ...berlin, ...hannover, carrier: 'Example Rail', number: 'ER 7', duration: '1h 40m' }, onward],
	layovers: [{ airport: 'Hannover Hbf', duration: '3h 50m', overnight: true }],
	...more
});
const trip = (more: object = {}, ...legs: object[]) => {
	const found = tripOf({ trip_type: 'one_way', total_price: 21.9, currency: 'EUR', legs: legs.length ? legs : [leg()], ...more }, 'en');
	if (!found) throw new Error('no trip');
	return found;
};

describe('tripOf', () => {
	// contract-test: tooling
	it('reads the rides, the night in between and both days', () => {
		const night = trip();
		expect(night.day).toBe('Saturday to Sunday, December 27');
		expect(changesOf(night)).toEqual(['1', 'Change']);
		const [only] = night.legs;
		expect(only.name).toBe('');
		expect(only.rides.map((r) => [r.from.time, r.from.station, r.to.time, r.to.station, r.words])).toEqual([
			['22:58', 'Berlin Hbf', '0:38', 'Hannover Hbf', 'Example Rail, ER 7, 1 h 40'],
			['4:28', 'Hannover Hbf', '5:46', 'Köln Hbf', 'Example Rail, 1 h 18']
		]);
		expect(only.changes).toEqual([{ lasts: '3 h 50', words: 'overnight in Hannover Hbf', overnight: true, notes: [], warning: '', nearby: [], nearbyFrom: '' }]);
	});

	// contract-test: tooling
	it('says what is different today', () => {
		const late = { ...berlin, ...hannover, actual_departure_time: '2026-12-26T23:10:00+01:00', departure_delay_minutes: 12, departure_platform: '4', departure_platform_changed: true, arrival_delay_minutes: 0, cancelled: true };
		const [ride] = trip({}, leg({ segments: [late], layovers: [] })).legs[0].rides;
		expect(ride.from).toMatchObject({ time: '23:10', planned: '22:58', delay: '12 min late', late: true, platform: '4', moved: true });
		expect(ride.to).toMatchObject({ time: '0:38', planned: '', delay: 'On time', late: false });
		expect(ride.cancelled).toBe(true);
	});

	// contract-test: tooling
	it('names the way there and back, and shows a leg without rides as one ride', () => {
		const both = trip({ trip_type: 'round_trip' }, leg(), leg({ departure: '2026-12-29T08:00:00+01:00', segments: [], layovers: [] }));
		expect(both.way).toBe('Round trip');
		expect(both.legs.map((l) => l.name)).toEqual(['There, Saturday, December 26', 'Back, Tuesday, December 29']);
		expect(both.legs[1].rides.map((r) => [r.from.time, r.from.station, r.to.station])).toEqual([['8:00', 'Berlin Hbf', 'Köln Hbf']]);
	});

	// contract-test: tooling
	it('keeps tickets, savings and everything worth knowing', () => {
		const full = trip({
			tickets: [
				{ route: 'Berlin -> Hannover', coverage: 'paid', price: 12, currency: 'EUR', booking_url: 'https://tickets.example.org/1', booking_provider: 'Example Rail' },
				{ route: 'Hannover -> Köln', coverage: 'pass' }
			],
			route_composition: { hub: 'Hannover Hbf', transfer_minutes: 230, savings: { amount: 20, currency: 'EUR' } },
			transfer_quality: { has_transfers: true, min_transfer_minutes: 230 }, optimization: { optimized_by: 'openmates', optimized_transfer_station: 'Hannover Hbf' },
			bookable_seats: 2, last_ticketing_date: '2026-12-24', co2_kg: 14, co2_difference_percent: -30, booking_url: 'https://tickets.example.org/all'
		});
		expect(full.tickets.map((t) => [t.route, t.price, t.book, t.href])).toEqual([
			['Berlin → Hannover', 'EUR 12', 'Book on Example Rail', 'https://tickets.example.org/1'],
			['Hannover → Köln', 'Covered by pass', 'Book', '']
		]);
		expect(full.ticketNotes[1]).toContain('Change at Hannover Hbf with 230 min.');
		expect(full.notes).toEqual([
			'Improved by OpenMates: you change in Hannover Hbf', 'Shortest change: 230 min', '2 seats left', 'Book by 2026-12-24', '14 kg CO2, 30% less than usual'
		]);
		expect(full.seller).toBe('tickets.example.org');
	});

	// contract-test: tooling
	it('opens only web pages and makes nothing up', () => {
		const bare = trip({ booking_url: 'javascript:alert(1)' });
		expect([bare.href, bare.seller, bare.notes, bare.tickets, bare.track]).toEqual(['', '', [], [], []]);
		expect(tripOf({ legs: [{ origin: 'Berlin' }] })).toBeNull();
	});
});

describe('linesOf', () => {
	// contract-test: tooling
	it('draws only rides with both places, and the flown route when there is one', () => {
		expect(linesOf(trip())).toEqual([[{ lat: 52.52, lon: 13.37 }, { lat: 52.37, lon: 9.74 }]]);
		const tracks = [{ lat: 1, lon: 2 }, { lat: 3, lon: 4 }];
		expect(linesOf(trip({ flight_track: { tracks } }))).toEqual([tracks]);
	});

	// contract-test: tooling
	it('bends the way of an airplane as on a globe', () => {
		const [line] = linesOf(trip({}, leg({ segments: [{ ...berlin, arrival_time: '2026-12-27T05:46:00+01:00', arrival_latitude: 40.64, arrival_longitude: -73.78, mode: 'airplane' }] })));
		expect(line.at(0)?.lat).toBeCloseTo(52.52, 3);
		expect(line.at(-1)?.lon).toBeCloseTo(-73.78, 3);
		expect(Math.max(...line.map((p) => p.lat)), 'further north than both ends').toBeGreaterThan(53);
	});
});
