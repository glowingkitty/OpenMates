/** Invented examples: no real person, place or offer. `hard` has long words and missing parts. */
import type { FactInfo } from './fact';

export const normal: FactInfo = {
	template: 'fact',
	lang: 'en',
	about: 'Largest planet',
	answer: 'Jupiter',
	text: 'All other planets together would fit inside it',
	emoji: '🪐',
	more: [
		{ kind: 'number', title: 'One turn takes', value: '10 hours', text: 'The shortest day of all planets', emoji: '🌀' },
		{ kind: 'note', title: 'Look for it at night', text: 'It is one of the brightest dots in the sky', emoji: '🔭' }
	]
};

export const hard: FactInfo = {
	template: 'fact',
	lang: 'de',
	about: 'Zuständig für Autozulassungen',
	answer: 'Kraftfahrzeugzulassungsbehörde',
	text: 'Terminvereinbarungen sind ausschließlich mit Fahrzeugidentifizierungsnummer möglich'
};

/** Only the answer. */
export const plain: FactInfo = { template: 'fact', lang: 'en', answer: '1969' };

/** Words of the usual length that just fit: nothing of them is left out on a card. */
export const tight: FactInfo = {
	template: 'fact',
	lang: 'en',
	about: 'How many bones an adult has',
	answer: '206 bones',
	text: 'Babies are born with around 300; many of them fuse over the years.',
	emoji: '🦴'
};

export const tightDate: FactInfo = {
	template: 'fact',
	lang: 'en',
	about: 'First possible end date',
	answer: '30 June 2027',
	text: "Three months' written notice, to any month's end",
	emoji: '📝'
};

export const tightDay: FactInfo = {
	template: 'fact',
	lang: 'en',
	about: 'Zoo visit in Rome',
	answer: 'Day three',
	text: 'Opens at 09:30; the park around it is good for lunch',
	emoji: '🦁'
};
