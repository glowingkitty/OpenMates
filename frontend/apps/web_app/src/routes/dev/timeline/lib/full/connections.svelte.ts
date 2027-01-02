/** The page of a search for connections: from where to where, how many on which day, and a line for each. */
import { opens, readStored } from '../chat/readFound';
import { day, text, type Content } from '../pictures/results/fields';
import { connectionOf, longDay, type Connection } from './connection';
import ConnectionRows from './ConnectionRows.svelte';
import { FoundList } from './foundList.svelte';
import type { ResultPage } from './resultPages';
import { S } from './strings';

export class FoundConnections extends FoundList<Connection> {
	readonly locale?: string;

	constructor(content: Content, chatId: string, locale?: string) {
		const read = async (id: string, signal: AbortSignal): Promise<Connection | null> => {
			const stored = await readStored(id, chatId, signal);
			const found = stored && connectionOf(stored.content, locale);
			return stored && found ? { ...found, embedId: opens(stored.type, stored.content) ? id : undefined, type: stored.type } : null;
		};
		super(content, chatId, read, (c) => connectionOf(c, locale));
		this.locale = locale;
	}

	/** The one day they all leave on; '' when there are several. */
	get date(): string {
		const dates = new Set(this.ready.map((c) => c.date));
		return dates.size === 1 ? [...dates][0] : '';
	}

	/** Day of one connection, named only when they leave on several days. */
	dayOf(c: Connection): string {
		return this.date ? '' : day(c.date, this.locale);
	}
}

/** Null without connections: an unfinished, failed or empty search keeps the current app's view, which says so. */
export function connectionsPage(content: Content, chatId: string, locale?: string): ResultPage | null {
	const found = new FoundConnections(content, chatId, locale);
	if (!found.count) return null;
	const title = (): string => {
		const { from = '', to = '' } = found.first ?? {};
		return from && to ? S.journey(from, to) : text(content, 'query') || S.connections;
	};
	return {
		app: 'travel',
		list: true,
		get picture() {
			return { look: 'thing', title: title(), detail: '', upright: false } as ResultPage['picture'];
		},
		get title() {
			return title();
		},
		get source() {
			return S.connectionsFound(found.count, found.date && longDay(found.date, locale));
		},
		facts: [],
		body: ConnectionRows,
		content: { found },
		used: '',
		close: () => found.close()
	};
}
