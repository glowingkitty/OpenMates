// contract-test-file: tooling
/** A line of the list of connections: what is stored, in the two ways it is stored, and nothing made up. */
import { describe, expect, it } from 'vitest';
import { connectionOf, longDay, minutesOf } from './connection';

const nested = {
	total_price: '27.90', currency: 'EUR', trip_type: 'one_way',
	legs: [
		{
			origin: 'Berlin Hbf', destination: 'Hamburg Hbf', departure: '2026-12-26T08:36:00+01:00', arrival: '2026-12-26T10:25:00+01:00', duration: '1h 49m', stops: 0,
			segments: [{ carrier: 'Example Rail', departure_is_daytime: true, arrival_is_daytime: true }]
		}
	]
};
const flat = {
	total_price: 27.9, currency: 'EUR',
	legs_0_origin: 'Berlin Hbf', legs_0_destination: 'Hamburg Hbf', legs_0_departure: '2026-12-26T08:36:00+01:00', legs_0_arrival: '2026-12-26T10:25:00+01:00',
	legs_0_duration: '1h 49m', legs_0_stops: 0, legs_0_segments_0_carrier: 'Example Rail', legs_0_segments_0_departure_is_daytime: true, legs_0_segments_0_arrival_is_daytime: true
};
const way = (more: object, leg: object = {}) => connectionOf({ ...nested, ...more, legs: [{ ...nested.legs[0], ...leg }] }, 'en');

describe('connectionOf', () => {
	// contract-test: tooling
	it('reads nested and flattened results the same way', () => {
		const line = connectionOf(nested, 'en');
		expect(line).toMatchObject({
			from: 'Berlin Hbf', to: 'Hamburg Hbf', date: '2026-12-26', leaves: '8:36', arrives: '10:25',
			leavesByDay: true, arrivesByDay: true, overnight: false, minutes: 109, detail: '1 h 49, direct', warning: '', price: '€27.90'
		});
		expect(connectionOf(flat, 'en')).toEqual(line);
	});

	// contract-test: tooling
	it('says what has to be known before taking it', () => {
		expect(way({}, { departure: '2026-12-26T22:58:00+01:00', arrival: '2026-12-27T05:46:00+01:00', stops: 1 })).toMatchObject({ overnight: true, detail: '1 h 49, 1 change' });
		expect(way({}, { arrival_delay_minutes: 12 })?.warning).toBe('12 min late');
		expect(way({}, { arrival_delay_minutes: 12, segments: [{ cancelled: true }] })?.warning).toBe('Cancelled');
	});

	// contract-test: tooling
	it('never shows a part of a price, a pass or an unknown price as the whole price', () => {
		expect(way({ fare: { amount: 12, currency: 'EUR', is_partial: true } })?.price).toBe('EUR 12 (partial fare)');
		expect(way({ fare: { is_pass_only: true, covered_by_passes: ['deutschland_ticket'] } })?.price).toBe('Covered by Deutschland-Ticket');
		expect(way({ total_price: undefined, fare: { confidence: 'unknown' } })?.price).toBe('Fare unknown');
		expect(way({ total_price: undefined })?.price).toBe('');
	});

	// contract-test: tooling
	it('leaves out what is not stored', () => {
		expect(connectionOf({ ...nested, legs: [{ origin: 'Berlin Hbf' }] })).toBeNull();
		expect(way({}, { duration: 'soon', stops: undefined, segments: [] })).toMatchObject({ detail: '', minutes: 0, leavesByDay: undefined });
	});

	// contract-test: tooling
	it('names a way back', () => {
		expect(connectionOf({ ...nested, trip_type: 'round_trip', legs: [nested.legs[0], nested.legs[0]] }, 'en')?.detail).toBe('1 h 49, direct, and back');
	});
});

// contract-test: tooling
it('reads durations and days as they are written', () => {
	expect([minutesOf('1d 2h 5m'), minutesOf('45m'), minutesOf('3h'), minutesOf('')]).toEqual([1565, 45, 180, 0]);
	expect(longDay('2026-12-26', 'en-GB')).toMatch(/^Saturday,? 26 December$/);
	expect(longDay('')).toBe('');
});
