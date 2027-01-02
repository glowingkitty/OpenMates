/** Invented examples of an explanation. `hard` has long words and leaves out what may be missing. */
import type { ExplanationInfo } from './explanation';

export const normal: ExplanationInfo = {
	template: 'explanation',
	lang: 'en',
	title: 'Why the sky is blue',
	short: 'Air scatters blue light the most, so it reaches your eyes from every side.',
	emoji: '🌤️',
	parts: [
		{ emoji: '☀️', title: 'Sunlight', text: 'Holds all colours together' },
		{ emoji: '💨', title: 'Air', text: 'Scatters the blue part' },
		{ emoji: '👀', title: 'Your eyes', text: 'See blue all around' }
	],
	more: [
		{ kind: 'note', title: 'In the evening it turns red', text: 'The light takes a longer way and loses its blue before it arrives.', emoji: '🌅' }
	]
};

export const hard: ExplanationInfo = {
	template: 'explanation',
	lang: 'de',
	title: 'Wärmepumpenaußeneinheiten',
	short: 'Ein Kältemittelkreislauf macht Umgebungsluft auch bei Minustemperaturen als Wärme nutzbar.',
	parts: [
		{ title: 'Verdampfung', text: 'Außentemperaturunterschiede reichen für das Kältemittel aus' },
		{ emoji: '🗜️', title: 'Verdichtungsprozess', text: 'Druck macht es heiß' },
		{ title: 'Heizungswasser', text: 'Fußbodenheizungsverteilerkreise werden angenehm warm' }
	]
};
