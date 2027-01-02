// contract-test-file: tooling
/** An event as its pages show it: the day and time at the event, and nothing that is not stored. */
import { describe, expect, it } from 'vitest';
import { eventOf, shortDay, whenOf, type EventLook } from './event';

const stored = {
	title: 'Strings by candlelight', date_start: '2026-12-26T19:00:00Z', date_end: '2026-12-26T21:00:00Z', timezone: 'Europe/Berlin', event_type: 'PHYSICAL',
	venue_name: 'Old Mill Hall', venue_address: 'Mill Street 1', venue_city: 'Berlin', venue_country: 'Germany', venue_lat: 52.5, venue_lon: 13.4,
	organizer_name: 'Candle Concerts', fee_amount: 18, fee_currency: 'eur', is_paid: true, rsvp_count: 120, url: 'https://tickets.example.org/strings'
};
const look = (more: object = {}): EventLook => {
	const e = eventOf({ ...stored, ...more }, 'en-GB');
	if (!e) throw new Error('no event');
	return e;
};

describe('eventOf', () => {
	// contract-test: tooling
	it('reads the day, the time and the place at the event', () => {
		expect(look()).toMatchObject({
			title: 'Strings by candlelight', day: '2026-12-26', starts: '20:00', ends: '22:00', price: '€18', paid: true, online: false, venue: 'Old Mill Hall', city: 'Berlin',
			address: 'Mill Street 1, Berlin, Germany', organiser: 'Candle Concerts', going: 120, href: 'https://tickets.example.org/strings', at: { lat: 52.5, lon: 13.4 }
		});
		expect(whenOf(look(), 2026, 'en-GB')).toMatch(/^Saturday,? 26 December, 20:00 – 22:00$/);
		expect(whenOf(look(), 2027, 'en-GB')).toMatch(/^Saturday,? 26 December 2026, 20:00 – 22:00$/);
	});

	// contract-test: tooling
	it('names both days of a longer event, and a day without a time', () => {
		expect(whenOf(look({ date_end: '2026-12-27T21:00:00Z' }), 2026, 'en-GB')).toMatch(/^Saturday,? 26 December, 20:00 – Sunday,? 27 December, 22:00$/);
		expect(whenOf(look({ date_start: '2026-12-26', date_end: undefined }), 2026, 'en-GB')).toMatch(/^Saturday,? 26 December$/);
	});

	// contract-test: tooling
	it('says free only when that is stored', () => {
		expect(look({ is_paid: false, fee_amount: undefined, fee_currency: undefined })).toMatchObject({ price: 'Free', paid: false });
		expect(look({ is_paid: undefined, fee_amount: undefined, fee_currency: undefined })).toMatchObject({ price: '', paid: undefined });
	});

	// contract-test: tooling
	it('leaves out what is missing or cannot be used', () => {
		expect(eventOf({ ...stored, title: ' ' })).toBeNull();
		expect(look({ event_type: 'ONLINE' })).toMatchObject({ venue: 'Online', address: '', at: undefined });
		expect(look({ url: 'javascript:alert(1)', venue_lat: 0, venue_lon: 0 })).toMatchObject({ href: '', at: undefined });
		expect(whenOf(look({ date_start: undefined, date_end: undefined }), 2026)).toBe('');
	});

	// contract-test: tooling
	it('names the date in a list as soon as the weekday is not enough', () => {
		const later = look({ date_start: '2027-01-16T19:00:00Z', date_end: undefined });
		expect(shortDay(look(), [look()], 'en-GB')).toBe('Saturday');
		expect(shortDay(look(), [look(), later], 'en-GB')).toMatch(/^Sat,? 26 Dec$/);
	});
});
