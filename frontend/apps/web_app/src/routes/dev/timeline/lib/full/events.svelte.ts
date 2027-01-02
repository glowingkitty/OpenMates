/** The pages of a search for events (drawing l31) and of one event (l32). */
import { opens, readStored } from '../chat/readFound';
import { foundOf } from '../chat/stepFound';
import { text, type Content } from '../pictures/results/fields';
import { eventOf, shortDay, whenOf, type EventLook } from './event';
import EventText from './EventText.svelte';
import { FoundList } from './foundList.svelte';
import type { ResultPage } from './resultPages';
import ResultRows, { type Row } from './ResultRows.svelte';
import { S } from './strings';

type Found = EventLook & { embedId?: string; type?: string };

/** Grounds of the days, in the order of the drawing. */
const GROUNDS = ['#f3d3d1', '#f5e6c4', '#d8dcf0'];

export class FoundEvents extends FoundList<Found> {
	readonly locale?: string;

	constructor(content: Content, chatId: string, locale?: string) {
		const read = async (id: string, signal: AbortSignal): Promise<Found | null> => {
			const stored = await readStored(id, chatId, signal);
			const found = stored && eventOf(stored.content, locale);
			return stored && found ? { ...found, embedId: opens(stored.type, stored.content) ? id : undefined, type: stored.type } : null;
		};
		super(content, chatId, read, (c) => eventOf(c, locale));
		this.locale = locale;
	}

	/** The one city they are all in; '' when there are several or one is not known. */
	get city(): string {
		const cities = new Set(this.ready.map((e) => e.city));
		return cities.size === 1 ? [...cities][0] : '';
	}

	get rows(): (Row | 'waits' | null)[] {
		return this.places.map((e, n) => {
			if (e === null || e === 'waits') return e;
			const detail = [shortDay(e, this.ready, this.locale), e.starts, e.price === S.free ? S.freeInList : e.price].filter(Boolean).join(', ');
			return { embedId: e.embedId, type: e.type, title: e.title, detail, tile: e.day ? { words: String(Number(e.day.slice(8))), ground: GROUNDS[n % GROUNDS.length] } : undefined };
		});
	}
}

/** Null without words or events: an unfinished, failed or empty search keeps the current app's view, which says so. */
export function eventsPage(content: Content, chatId: string, locale?: string): ResultPage | null {
	const title = text(content, 'query');
	if (!title) return null;
	const found = new FoundEvents(content, chatId, locale);
	if (!found.count) return null;
	return {
		app: 'events',
		list: true,
		picture: { look: 'thing', title, detail: '', upright: false },
		title,
		get source() {
			return S.eventsFound(found.count, found.city);
		},
		facts: [],
		body: ResultRows,
		content: { found },
		used: '',
		close: () => found.close()
	};
}

export function eventPage(content: Content, locale?: string): ResultPage | null {
	const event = eventOf(content, locale);
	const picture = foundOf('events', 'search', content, locale);
	if (!event || !picture) return null;
	const facts: ResultPage['facts'] = [];
	if (event.venue) facts.push([event.venue, event.city && event.city !== event.venue ? event.city : S.place]);
	if (event.price) facts.push([event.price, S.tickets]);
	return {
		app: 'events',
		picture: { ...picture, title: event.title },
		title: event.title,
		source: whenOf(event, new Date().getFullYear(), locale),
		facts,
		pen: 'text',
		go: event.href ? { label: event.paid ? S.getTickets : S.openEvent, href: event.href } : undefined,
		body: EventText,
		content: { event, people: [event.organiser && S.organisedBy(event.organiser), event.going === undefined ? '' : S.going(event.going.toLocaleString(locale))].filter(Boolean).join(', ') },
		used: ''
	};
}
