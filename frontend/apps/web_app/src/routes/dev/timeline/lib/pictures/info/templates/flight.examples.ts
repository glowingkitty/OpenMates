/** Invented examples: no real person, place or offer. `hard` has long words and missing parts. */
import type { FlightInfo } from './flight';

export const normal: FlightInfo = {
	template: 'flight',
	lang: 'en',
	from: { name: 'Oslo', time: '7:45', day: '3 May' },
	to: { name: 'Lisbon', time: '13:05', day: '3 May' },
	price: '184 €',
	way: '6 hours 20, one stop',
	stops: ['Zurich'],
	more: [
		{
			kind: 'bars',
			title: 'What the others cost',
			items: [
				{ name: 'Example Air', text: '184 €', v: 184, best: true },
				{ name: 'Sample Jet', text: '212 €', v: 212 },
				{ name: 'North Wings', text: '239 €', v: 239 }
			]
		},
		{ kind: 'number', title: 'The fastest', value: '4 h 10', text: 'Sample Jet, 9:20, no stop', emoji: '✈️' }
	]
};

export const hard: FlightInfo = {
	template: 'flight',
	lang: 'de',
	from: { name: 'Frankfurt am Main Flughafen', time: '10:00 PM', day: 'Donnerstag, 24. September' },
	to: { name: 'San Francisco International', time: '11:55 PM', day: 'am selben Abend' },
	price: '1.284,90 €',
	way: '16 Stunden 55 Minuten, drei Zwischenstopps',
	stops: ['Kopenhagen', 'Reykjavik', 'Minneapolis']
};
