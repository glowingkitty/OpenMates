/** Invented examples: no real person, place or offer. `hard` has long words and missing parts. */
import type { TimetableInfo } from './timetable';

export const normal: TimetableInfo = {
	template: 'timetable',
	lang: 'en',
	place: 'Utrecht',
	when: '6–8',
	whenText: 'March 2027',
	title: 'Weekend of Small Museums',
	emoji: '🏛️',
	itemsTitle: 'The first morning',
	items: [
		{ start: '10:00', end: '10:40', title: 'Welcome in the courtyard', place: 'Courtyard' },
		{ start: '10:45', end: '11:45', title: 'Clocks from the inside', place: 'Hall 1' },
		{ start: '10:50', end: '11:30', title: 'Paper made by hand', place: 'Workshop' },
		{ start: '11:00', end: '11:50', title: 'Maps that were wrong', place: 'Attic' }
	],
	note: 'Three of them overlap.',
	more: [{ kind: 'note', title: 'Children go in free', emoji: '🎟️' }]
};

export const hard: TimetableInfo = {
	template: 'timetable',
	lang: 'de',
	when: '27. Februar',
	items: [
		{ day: 'Sa. 27. Februar', start: '19:30', title: 'Orchesterkonzert des Musikschulverbandes', place: 'Veranstaltungszentrum Beispielhausen' },
		{ day: 'So. 28. Februar', title: 'Flohmarkt' }
	]
};

export const full: TimetableInfo = {
	template: 'timetable',
	lang: 'en',
	when: '9:00',
	items: Array.from({ length: 8 }, (_, i) => ({ start: `${9 + Math.floor(i / 4)}:${i % 2 ? '15' : '00'}`, end: `${10 + Math.floor(i / 4)}:00`, title: `Workshop number ${i + 1} with a rather long name`, place: `Room ${i + 1}` }))
};
