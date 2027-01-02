import { describe, expect, it } from 'vitest';
import type { TimelineCard } from '../core/types';
import { listRows, type Entry } from './listRows';

const card = (id: string): TimelineCard => ({ id, source: 'chat', state: 'done', title: id, time: 0 });

/** `days` days with `chats` chats each, between "Earlier months" and the closing headings. */
function timeline(days: number, chats: number, closing: string[]): Entry[] {
	const out: Entry[] = [{ kind: 'm', key: 'months', label: 'Earlier months' }];
	for (let d = 0; d < days; d += 1) {
		out.push({ kind: 'd', key: `day${d}`, label: `day${d}` });
		for (let c = 0; c < chats; c += 1) {
			const id = `day${d}-chat${c}`;
			out.push({ kind: 'i', key: id, card: card(id), day: `day${d}` });
		}
	}
	return [...out, ...closing.map((key): Entry => ({ kind: 'd', key, label: key }))];
}

describe('rows of the list beside the line', () => {
	const closing = ['running', 'now', 'next', 'foryou'];
	const entries = timeline(6, 12, closing);

	// contract-test: tooling
	it('keeps the first and the closing rows wherever the pointer is', () => {
		for (let sel = -1; sel < entries.length; sel += 1) {
			const rows = listRows(entries, closing.length, sel, 18);
			expect(rows.length).toBeLessThanOrEqual(18);
			expect(rows.length).toBeGreaterThanOrEqual(17);
			expect(rows[0].e.kind).toBe('m');
			expect(rows.slice(-closing.length).map(({ e }) => e.key)).toEqual(closing);
			expect(rows[1].e.kind).toBe('d');
			expect(new Set(rows.map(({ i }) => i)).size).toBe(rows.length);
			for (const { e, i } of rows) expect(entries[i]).toBe(e);
		}
	});

	// contract-test: tooling
	it('shows the chat under the pointer', () => {
		entries.forEach((entry, sel) => {
			if (entry.kind !== 'i') return;
			expect(listRows(entries, closing.length, sel, 18).some(({ i }) => i === sel)).toBe(true);
		});
	});

	// contract-test: tooling
	it('shows everything while it fits', () => {
		const few = timeline(1, 2, ['now']);
		expect(listRows(few, 1, 2, 18).map(({ e }) => e.key)).toEqual(['months', 'day0', 'day0-chat0', 'day0-chat1', 'now']);
	});
});
