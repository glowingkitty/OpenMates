/** Invented examples: no real person, place or offer. `hard` has long words and missing parts. */
import type { VideosInfo } from './videos';

export const normal: VideosInfo = {
	template: 'videos',
	lang: 'en',
	label: 'Start with this one',
	first: { id: 'v1', title: 'How tides work', by: 'Harbour School', length: '4:20', unit: 'minutes', note: 'the shortest of four' },
	othersTitle: 'Then, if you want more',
	others: [
		{ id: 'v2', title: 'Why some bays have none', by: 'Coast Notes', length: '11:05', unit: 'minutes' },
		{ id: 'v3', title: 'Sailing with the tide', by: 'Small Boats', length: '18:30', unit: 'minutes' }
	],
	more: [{ kind: 'note', title: 'The moon pulls, the sea follows', emoji: '🌊' }]
};

export const hard: VideosInfo = {
	template: 'videos',
	lang: 'de',
	first: { title: 'Donaudampfschifffahrtsgesellschaft: die vollständige Geschichte in einem einzigen langen Vortrag', by: 'Beispielkanal für Verkehrsgeschichte', length: '10:10:01' },
	others: [{ title: 'Kurz' }, { title: 'Die Entwicklung der Binnenschifffahrtsverwaltung seit dem neunzehnten Jahrhundert', length: '1:02:33', unit: 'Stunden' }]
};

/** Words of the usual length that just fit: nothing of them is left out on a card. */
export const tight: VideosInfo = {
	template: 'videos',
	lang: 'en',
	first: { title: 'What is Retrieval-Augmented Generation (RAG)?', length: '6:36', unit: 'minutes', by: 'Example Channel' }
};
