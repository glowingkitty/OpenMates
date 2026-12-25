/** Invented examples: no real person, place or offer. `hard` has long words and missing parts. */
import type { StepsInfo } from './steps';

export const normal: StepsInfo = {
	template: 'steps',
	lang: 'en',
	title: 'Repot the basil',
	text: 'For a window without midday sun',
	emoji: '🪴',
	steps: [
		{ title: 'Water it first', text: 'An hour before, so the roots hold together', emoji: '💧' },
		{ title: 'Pick a larger pot', text: 'Two fingers wider, with a hole below', emoji: '🪴' },
		{ title: 'Loosen the roots', text: 'With your fingers, only at the edge', emoji: '🖐️' },
		{ title: 'Fill in fresh soil', emoji: '🟤' },
		{ title: 'Leave it in the shade', text: 'Two days, then back to the window', emoji: '⛅' }
	],
	more: [{ kind: 'note', title: 'Pick from the top', text: 'Then it grows wide instead of tall', emoji: '🌿' }]
};

export const hard: StepsInfo = {
	template: 'steps',
	lang: 'de',
	title: 'Geschwindigkeitsbegrenzung am Lastenfahrrad einstellen',
	steps: [
		{ title: 'Schraubenschlüssel und Sicherheitshandschuhe bereitlegen' },
		{ title: 'Akku herausnehmen', text: 'Bei Lithium-Ionen-Akkus unbedingt die Aufbewahrungstemperatur beachten' },
		{ title: 'Motorabdeckung lösen' },
		{ title: 'Verbindungsstecker abziehen', emoji: '🔌' },
		{ title: 'Drehmomentschlüssel ansetzen' },
		{ title: 'Höchstgeschwindigkeit wählen' },
		{ title: 'Alles wieder zusammenbauen' },
		{ title: 'Probefahrt' }
	]
};
