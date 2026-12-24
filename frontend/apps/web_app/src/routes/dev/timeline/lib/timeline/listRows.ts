/**
 * Which rows the list beside the line shows. "Earlier months" stays first and the closing rows
 * (Running, Now, Quiet hours, Next, For you) stay last; only the days and chats between them move
 * with the pointer when there are more of them than fit.
 */
import type { TimelineCard } from '../core/types';

export type Entry =
	| { kind: 'm'; key: string; label: string }
	| { kind: 'd'; key: string; label: string }
	| { kind: 'i'; key: string; card: TimelineCard; day: string };

/** A row with its place among all entries, which is what the pointer and a jump refer to. */
export interface ListRow {
	e: Entry;
	i: number;
}

/**
 * `entries`: "Earlier months", then days with their chats, then `closing` headings.
 * `sel`: the entry under the pointer (-1: none). `room`: how many rows fit.
 */
export function listRows(entries: Entry[], closing: number, sel: number, room: number): ListRow[] {
	const all = entries.map((e, i) => ({ e, i }));
	if (all.length <= room) return all;
	const first = all.slice(0, 1);
	const last = all.slice(all.length - closing);
	const middle = all.slice(1, all.length - closing);
	const size = Math.max(1, room - first.length - last.length);
	const start = Math.max(0, Math.min(middle.length - size, sel - 1 - Math.floor(size / 2)));
	let part = middle.slice(start, start + size);
	const top = part[0]?.e;
	// Rows that start inside a day keep that day's heading on top. The day's last chat would give way
	// to a heading that then names nothing: start one later.
	if (top?.kind === 'i') {
		const heading = middle.find(({ e }) => e.kind === 'd' && e.key === top.day);
		if (part[1]?.e.kind === 'd') part = middle.slice(start + 1, start + 1 + size);
		else if (heading) part = [heading, ...part.slice(1)];
	}
	return [...first, ...part, ...last];
}
