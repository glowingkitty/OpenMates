/** The pages of a search for places (drawing l20) and of one place (l21). */
import { opens, readStored } from '../chat/readFound';
import { records, text, type Content } from '../pictures/results/fields';
import { FoundList } from './foundList.svelte';
import { placeOf, type PlaceLook } from './place';
import PlaceText from './PlaceText.svelte';
import type { ResultPage } from './resultPages';
import ResultRows, { type Row } from './ResultRows.svelte';
import { S } from './strings';

type Found = PlaceLook & { embedId?: string; type?: string };

/** One pin; `n` is the number on it, in the order of the list. */
export interface Pin {
	lat: number;
	lon: number;
	label: string;
	n?: number;
	embedId?: string;
	type?: string;
}

const GROUNDS = ['#ecdccb', '#f5e6c4', '#dbecd6'];

export class FoundPlaces extends FoundList<Found> {
	constructor(content: Content, chatId: string, locale?: string) {
		const read = async (id: string, signal: AbortSignal): Promise<Found | null> => {
			const stored = await readStored(id, chatId, signal);
			const found = stored && placeOf(stored.content, locale);
			return stored && found ? { ...found, embedId: opens(stored.type, stored.content) ? id : undefined, type: stored.type } : null;
		};
		super(content, chatId, read, (c) => placeOf(c, locale));
	}

	/** The pins come together, when all is read: the map then shows all of them at once. */
	get pins(): Pin[] {
		if (this.places.includes('waits')) return [];
		return this.ready.flatMap((p, i) => (p.at ? [{ ...p.at, label: p.title, n: i + 1, embedId: p.embedId, type: p.type }] : []));
	}

	get rows(): (Row | 'waits' | null)[] {
		let n = 0;
		return this.places.map((p) => {
			if (p === null || p === 'waits') return p;
			const ground = GROUNDS[n % GROUNDS.length];
			n += 1;
			return {
				embedId: p.embedId, type: p.type, title: p.title, detail: [p.distance, p.address || p.kind].filter(Boolean).join(', '),
				tile: { words: String(n), ground }, image: p.image, end: p.rating
			};
		});
	}
}

/** What the search says about itself, for example places left out because their hours are not known. */
function notesOf(content: Content): string[] {
	const [group] = records(content.results);
	const notes = content.warnings ?? group?.warnings;
	const all = typeof notes === 'string' ? notes.split('|') : Array.isArray(notes) ? notes : [];
	return all.filter((note): note is string => typeof note === 'string' && note.trim() !== '');
}

/** Null without words or places: an unfinished, failed or empty search keeps the current app's view, which says so. */
export function placesPage(content: Content, chatId: string, locale?: string): ResultPage | null {
	const title = text(content, 'query');
	if (!title) return null;
	const found = new FoundPlaces(content, chatId, locale);
	if (!found.count) return null;
	const provider = text(content, 'provider');
	return {
		app: 'maps',
		list: true,
		get picture() {
			return { look: 'thing', title, detail: '', upright: false, image: found.ready.find((p) => p.image)?.image } as ResultPage['picture'];
		},
		get pins() {
			return found.pins;
		},
		title,
		get source() {
			return S.placesFound(found.count, provider);
		},
		facts: [],
		pen: 'text',
		body: ResultRows,
		content: { found, notes: notesOf(content) },
		used: '',
		close: () => found.close()
	};
}

export function placePage(content: Content, locale?: string): ResultPage | null {
	const place = placeOf(content, locale);
	if (!place) return null;
	const facts: ResultPage['facts'] = [];
	if (place.rating) facts.push([place.rating, place.reviews === undefined ? S.rating : S.reviews(place.reviews, place.reviews.toLocaleString(locale))]);
	if (place.distance) facts.push([place.distance, S.away]);
	return {
		app: 'maps',
		picture: { look: 'thing', title: place.title, detail: place.address, upright: false, image: place.image || undefined },
		pins: place.at ? [{ ...place.at, label: place.title }] : undefined,
		title: place.title,
		source: place.address || place.kind,
		facts,
		pen: 'text',
		go: place.href ? { label: S.openInMaps, href: place.href } : undefined,
		body: PlaceText,
		content: { place },
		used: ''
	};
}
