/**
 * What a stored search found, in the order of the search. Everything is read at once; what cannot
 * be read is left out, never made up.
 */
import { childIds, records, type Content } from '../pictures/results/fields';

/** One place in the list: not read yet, left out, or what was found. */
export type Place<T> = T | null | 'waits';

export class FoundList<T extends object> {
	places = $state.raw<Place<T>[]>([]);
	/** The chat the search was made in; what it found is stored under it. */
	readonly chatId: string;
	#stop = new AbortController();

	/** `read`: one thing by its id; `inside`: one that an older search keeps in itself. */
	constructor(content: Content, chatId: string, read: (id: string, signal: AbortSignal) => Promise<T | null>, inside: (content: Content) => T | null) {
		this.chatId = chatId;
		const ids = childIds(content);
		if (!ids.length) {
			this.places = records(content.results).map(inside);
			return;
		}
		this.places = ids.map(() => 'waits');
		ids.forEach((id, n) => void this.#fill(n, read(id, this.#stop.signal)));
	}

	async #fill(n: number, reading: Promise<T | null>): Promise<void> {
		let found: T | null = null;
		try {
			found = await reading;
		} catch (error) {
			if (!this.#stop.signal.aborted) console.error('[timeline/full] a found result could not be read', error);
		}
		if (!this.#stop.signal.aborted) this.places = this.places.map((p, i) => (i === n ? found : p));
	}

	/** What is there or still being read. */
	get count(): number {
		return this.places.filter((p) => p !== null).length;
	}

	/** What is there. */
	get ready(): T[] {
		return this.places.filter((p): p is T => p !== null && p !== 'waits');
	}

	/** The first one that is read stands for the search where it is shown small. */
	get first(): T | undefined {
		return this.ready[0];
	}

	/** Ends what is still being read. */
	close(): void {
		this.#stop.abort();
	}
}
