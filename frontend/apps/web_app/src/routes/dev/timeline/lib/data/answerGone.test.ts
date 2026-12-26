// contract-test-file: tooling
/** An answer that is only missing here keeps its picture; one that was really deleted loses it. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ here: false, page: undefined as unknown, asked: 0 }));
vi.mock('@repo/ui', () => ({ chatDB: { getMessage: async () => (h.here ? {} : null) } }));
vi.mock('./chatContent', () => ({
	queued: (run: () => Promise<unknown>) => run(),
	newestMessages: async () => {
		h.asked += 1;
		if (!h.page) throw new Error('offline');
		return h.page;
	}
}));
const { answerGone, isLater } = await import('./answerGone');

const now = Date.now() / 1000;
const row = (message_id: string, role: string, ago: number) => ({ message_id, role, created_at: now - ago });
const picture = { answer: 'answer', answerAt: now - 5000 };

describe('whether an answer was deleted', () => {
	beforeEach(() => {
		h.here = false;
		h.asked = 0;
		vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	});

	it('asks nobody while the answer is on this device', async () => {
		h.here = true;
		expect(await answerGone('chat', picture)).toBe(false);
		expect(h.asked).toBe(0);
	});

	it.each([
		['the server has it', false, { hasOlder: false, messages: [row('q', 'user', 5010), row('answer', 'assistant', 5000)] }],
		['it has another id now', false, { hasOlder: false, messages: [row('q', 'user', 5010), row('new', 'assistant', 5001)] }],
		['the server cannot be reached', false, undefined],
		['the page is empty', false, { hasOlder: false, messages: [] }],
		['it may be further back', false, { hasOlder: true, messages: [row('late', 'assistant', 4000)] }],
		['the chat is so new that the answer may not be stored yet', false, { hasOlder: false, messages: [row('q', 'user', 30)] }],
		['the whole chat is without it', true, { hasOlder: false, messages: [row('q', 'user', 5010)] }],
		['the page reaches back past it', true, { hasOlder: true, messages: [row('q', 'user', 5010), row('late', 'assistant', 4000)] }]
	])('%s: %s', async (_, gone, page) => {
		h.page = page;
		expect(await answerGone('chat', picture)).toBe(gone);
	});

	it('tells the next answer from an older one', () => {
		expect(isLater(picture, undefined)).toBe(false);
		expect(isLater(picture, { id: 'before', at: now - 6000 })).toBe(false);
		expect(isLater(picture, { id: 'next', at: now - 4000 })).toBe(true);
	});
});
