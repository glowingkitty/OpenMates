// contract-test-file: tooling
/** What a stored place says on its page. */
import { describe, expect, it } from 'vitest';
import { placeOf } from './place';

const stored = { name: 'Corner Bakery', formatted_address: '1 Example Street', location: { latitude: 52.5, longitude: 13.4 }, rating: 4.7, user_rating_count: 212, types: ['coffee_shop'], place_id: 'abc', distance_meters: 1250 };

describe('a stored place', () => {
	// contract-test: tooling
	it('is read with its facts', () => {
		expect(placeOf(stored, 'en')).toMatchObject({ title: 'Corner Bakery', at: { lat: 52.5, lon: 13.4 }, rating: '4.7', reviews: 212, kind: 'Coffee shop', distance: '1.3 km', href: 'https://www.google.com/maps/place/?q=place_id:abc' });
	});
	// contract-test: tooling
	it('is read the same when the server flattened it', () => {
		const flat = { name: 'Corner Bakery', location_latitude: 52.5, location_longitude: 13.4, types: 'coffee_shop|food', opening_hours_weekdayDescriptions: 'Monday: 9–18|Tuesday: closed' };
		expect(placeOf(flat, 'en')).toMatchObject({ at: { lat: 52.5, lon: 13.4 }, kind: 'Coffee shop', hours: ['Monday: 9–18', 'Tuesday: closed'] });
	});
	// contract-test: tooling
	it('opens by its point when the id is not one of Google Maps', () => {
		expect(placeOf({ ...stored, place_id: 'geoapify:1' }, 'en')?.href).toBe('https://www.google.com/maps/search/?api=1&query=52.5,13.4');
	});
	// contract-test: tooling
	it('says nothing that is not stored', () => {
		expect(placeOf({ name: 'Corner Bakery', website_uri: 'javascript:alert(1)', rating: 0 }, 'en')).toMatchObject({ rating: '', distance: '', website: '', href: '', hours: [], at: undefined });
		expect(placeOf({ formatted_address: '1 Example Street' })).toBeNull();
	});
});
