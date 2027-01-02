/** Invented examples: no real person, place or offer. `hard` has long words and missing parts. */
import type { YesNoInfo } from './yesno';

export const normal: YesNoInfo = {
	template: 'yesno',
	lang: 'en',
	answer: 'Yes',
	reason: 'Wash it now, rain comes at 15',
	emoji: '🧺',
	hours: [14, 9, 11, 16, 22, 31, 48, 66, 79, 84, 72].map((v, i) => ({ at: String(i + 9), v, text: `${v} %`, good: i < 5 })),
	more: [
		{
			kind: 'tiles',
			title: 'Until then',
			items: [
				{ emoji: '🌬️', value: '17', text: 'km/h wind' },
				{ emoji: '🌡️', value: '21°', text: 'at noon' },
				{ emoji: '💧', value: '48 %', text: 'humidity' }
			]
		},
		{ kind: 'note', title: 'Thick towels need longer', text: 'Hang them in the sun first', emoji: '☀️' }
	]
};

export const hard: YesNoInfo = {
	template: 'yesno',
	lang: 'de',
	answer: 'Lieber nicht',
	reason: 'Hochgeschwindigkeitszüge sind nachmittags überfüllt',
	hours: ['8 Uhr', '10 Uhr', '12 Uhr', '14 Uhr', '16 Uhr', '18 Uhr', '20 Uhr', '22 Uhr'].map((at, i) => ({ at, v: 100 + i * 175, text: `${100 + i * 175} Reisende`, good: i === 7 }))
};

/** Complete without hours, too. */
export const plain: YesNoInfo = {
	template: 'yesno',
	lang: 'en',
	answer: 'No',
	reason: 'Raw beans are not safe to eat',
	emoji: '🫘',
	more: [{ kind: 'number', title: 'Boil them for', value: '10 minutes', text: 'After a night in water', emoji: '🍲' }]
};

/** Words of the usual length that just fit: nothing of them is left out on a card. */
export const tight: YesNoInfo = {
	template: 'yesno',
	lang: 'en',
	answer: 'No visa needed',
	reason: 'Up to 90 days as a tourist, with a German passport',
	emoji: '🛂'
};

export const tightVisa: YesNoInfo = {
	template: 'yesno',
	lang: 'en',
	answer: 'No visa',
	reason: 'German passport: up to 90 days as a tourist',
	emoji: '🛂'
};

export const tightRice: YesNoInfo = {
	template: 'yesno',
	lang: 'en',
	answer: 'Yes',
	reason: 'Cool within an hour, then freeze flat',
	emoji: '🍚'
};
