// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { infoOf } from './fromResults';
import { lengthOf } from './templates/videos';

const search = (skill: string, ...results: Record<string, unknown>[]) => infoOf({ kind: skill, id: 's', results: results.map((content, i) => ({ id: `r${i}`, content })) }, 'en-GB');

describe('pictures from stored results', () => {
	const flight = {
		transport: 'airplane', total_price: '184.00', currency: 'EUR', origin: 'Oslo (OSL)', destination: 'Lisbon (LIS)',
		departure: '2027-05-03 07:45', arrival: '2027-05-03 13:05', duration: '6h 20m', stops: 1, carriers: ['Example Air']
	};
	it('fills a flight, nested or flattened', () => {
		const nested = { ...flight, legs: [{ segments: [
			{ departure_station: 'Oslo (OSL)', departure_time: '2027-05-03 07:45', arrival_station: 'Zurich (ZRH)', arrival_time: '2027-05-03 10:10' },
			{ departure_station: 'Zurich (ZRH)', departure_time: '2027-05-03 11:00', arrival_station: 'Lisbon (LIS)', arrival_time: '2027-05-03 13:05' }
		] }] };
		expect(search('travel:search_connections', nested, { ...flight, total_price: 212, carriers: 'Sample Jet|Other' })).toMatchObject({
			template: 'flight', from: { name: 'Oslo', time: '07:45', day: '3 May' }, to: { name: 'Lisbon', time: '13:05' },
			price: '€184', way: '6h 20m, one stop', stops: ['Zurich'],
			more: [{ kind: 'bars', items: [{ name: 'Example Air, 07:45', best: true }, { name: 'Sample Jet, 07:45', best: false }] }]
		});
		const flat = { legs_0_origin: 'Oslo', legs_0_destination: 'Lisbon', legs_0_departure: '2027-05-03T07:45', legs_0_arrival: '2027-05-03T13:05', legs_0_duration: '5h 20m' };
		expect(search('travel:search_connections', flat)).toMatchObject({ price: undefined, way: '5h 20m, no stop', stops: [], more: undefined });
	});
	it('draws no flight for a train or without times', () => {
		expect(search('travel:search_connections', { ...flight, transport: 'train' })).toBeUndefined();
		expect(search('travel:search_connections', { ...flight, arrival: '' })).toBeUndefined();
	});

	it('fills videos and reads their length', () => {
		expect([lengthOf('PT10H1M1S'), lengthOf('PT4M5S'), lengthOf('PT2H'), lengthOf('P0D'), lengthOf('')]).toEqual(['10:01:01', '4:05', '2:00:00', '', '']);
		expect(search('videos:search', { title: 'How tides work', channelTitle: 'Harbour School', duration: 'PT4M20S' }, { title: '' }, { title: 'Second' })).toMatchObject({
			first: { title: 'How tides work', by: 'Harbour School', length: '4:20', unit: 'minutes' }, others: [{ title: 'Second', length: undefined }]
		});
	});

	it('fills a recipe with its steps', () => {
		expect(search('nutrition:search_recipes', { title: 'Bread soup', total_time_minutes: 35, servings: 3, ingredients: [{ amount: 800, unit: 'g', name: 'Tomatoes' }, { name: 'Salt' }], instructions: [{ step: 1, text: 'Cut.' }] })).toMatchObject({
			time: { value: '35', minutes: 35 }, serves: 'For 3 people', parts: [{ name: 'Tomatoes', amount: '800 g' }, { name: 'Salt', amount: undefined }], more: [{ kind: 'list', items: [{ title: 'Cut.', label: '1' }] }]
		});
		expect(search('nutrition:search_recipes', { title: 'Only a name' })).toBeUndefined();
	});

	it('fills a place with stored facts only, never with a check mark or "open now"', () => {
		const made = search('maps:search', { displayName: 'Lantern Library', formatted_address: '12 Example Street', rating: 4.6, user_rating_count: 1204, open_now: true, next_close_time: '2027-05-03T22:00', opening_hours: { weekdayDescriptions: ['Monday: 9–22'] } });
		expect(made).toMatchObject({ name: 'Lantern Library', facts: [{ text: '★ 4.6 from 1,204 reviews' }], more: [{ items: [{ title: 'Monday: 9–22' }] }] });
		expect(JSON.stringify(made)).not.toMatch(/checked|open now|22:00/i);
	});

	it('fills a timetable in the order of time', () => {
		const event = (title: string, start: string, end?: string) => ({ title, date_start: start, date_end: end, venue: { name: 'Hall 1', city: 'Utrecht' } });
		expect(search('events:search', event('Late', '2027-03-07T20:00:00+01:00'), event('Early', '2027-03-06T10:00:00+01:00', '2027-03-06T11:00:00+01:00'))).toMatchObject({
			place: 'Utrecht', when: '6 Mar', whenText: 'to 7 Mar', items: [{ title: 'Early', day: '6 Mar', start: '10:00', end: '11:00' }, { title: 'Late', end: undefined }]
		});
		expect(search('events:search', { title: 'No date' })).toBeUndefined();
	});

	it('says which results it shows, and when it shows only a part of the search', () => {
		const video = (title: string) => ({ title, duration: 'PT1M' });
		expect(search('videos:search', video('One'), video('Two'))?.shows).toEqual([{ id: 's' }, { id: 'r0' }, { id: 'r1' }]);
		expect(search('videos:search', video('One'), video('Two')), 'a press opens the stored result').toMatchObject({ first: { id: 'r0' }, others: [{ id: 'r1' }] });
		expect(search('videos:search', video('One'), { title: '' })?.shows).toEqual([{ id: 's', part: true }, { id: 'r0' }]);
		const results = [{ id: 'r0', content: video('One') }];
		expect(infoOf({ kind: 'videos:search', id: 's', total: 9, results })?.shows).toEqual([{ id: 's', part: true }, { id: 'r0' }]);
		expect(infoOf({ kind: 'videos-video', results })?.shows).toEqual([{ id: 'r0' }]);
	});

	it('makes nothing from other searches', () => {
		expect(search('web:search', { title: 'A page' })).toBeUndefined();
	});
});
