/** Invented examples of a number: compared, alone, and with very long words. */
import type { NumberInfo } from './number';

export const normal: NumberInfo = {
	template: 'number',
	lang: 'en',
	title: 'This year you walked',
	value: '1,460 km',
	text: 'About four kilometres every day.',
	emoji: '🥾',
	compared: [
		{ name: 'This year', text: '1,460 km', v: 1460 },
		{ name: 'Last year', text: '980 km', v: 980 }
	],
	more: [{ kind: 'note', title: 'You walk more in summer', text: 'Your longest day was a Sunday in May.', emoji: '☀️' }]
};

export const hard: NumberInfo = {
	template: 'number',
	lang: 'de',
	title: 'Jahresstromverbrauch Einfamilienhaus',
	value: '12.840,5 kWh',
	compared: [
		{ name: 'Wärmepumpenheizung', text: '12.840,5 kWh', v: 12840.5 },
		{ name: 'Warmwasserbereitung', text: '2.310 kWh', v: 2310 },
		{ name: 'Waschmaschine', text: '0 kWh', v: 0 },
		{ name: 'Sonstiges', text: '412,3 kWh', v: 412.3 }
	]
};

/** In the order of time: the number that was asked for is the last one. */
export const tightMonths: NumberInfo = {
	template: 'number',
	lang: 'en',
	title: 'Groceries in November',
	value: '€412',
	emoji: '🛒',
	compared: [
		{ name: 'October', text: '€368', v: 368 },
		{ name: 'November', text: '€412', v: 412 }
	]
};
