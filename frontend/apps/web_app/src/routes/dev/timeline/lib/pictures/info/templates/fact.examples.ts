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
