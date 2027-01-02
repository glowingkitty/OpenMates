/** Invented examples: no real person, place or offer. `hard` has long words and missing parts. */
import type { PlaceInfo } from './place';

export const normal: PlaceInfo = {
	template: 'place',
	lang: 'en',
	name: 'Lantern Library',
	address: '12 Example Street',
	emoji: '📚',
	facts: [
		{ text: 'Open until 22:00', note: 'Confirmed', checked: true },
		{ text: 'Quiet rooms', note: 'Confirmed', checked: true },
		{ text: 'Sockets at the desks', note: 'Nobody has confirmed it', checked: false },
		{ text: 'Step-free entrance', note: 'Nobody has confirmed it', checked: false }
	],
	othersTitle: 'Also near',
	others: [
		{ name: 'Reading Room North', address: '4 Sample Square', label: 'until', value: '20:00' },
		{ name: 'Canal Study Hall', address: '31 Test Lane', label: 'until', value: '18:30' }
	]
};

export const hard: PlaceInfo = {
	template: 'place',
	lang: 'de',
	name: 'Stadtteilbibliothek Beispielhausen-Nordwest',
	address: 'Musterfrau-Beispielmann-Straße 128, 12345 Beispielhausen',
	facts: [{ text: 'Geöffnet bis 20:00, donnerstags bis 22:00' }, { text: '★ 4,6 aus 1.204 Bewertungen' }]
};

/** Words of the usual length that just fit: nothing of them is left out on a card. */
export const tight: PlaceInfo = {
	template: 'place',
	lang: 'en',
	name: 'EXAMPLE COFFEE am Tempelhofer Feld',
	facts: [{ text: '★ 4.7 from 69 reviews' }]
};
