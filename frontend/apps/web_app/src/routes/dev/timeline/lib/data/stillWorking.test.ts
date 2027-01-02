// contract-test-file: tooling
/** A card does not stay at "Working on your reply" when the word that the chat is done got lost. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ messages: [] as { role: string; content: string; status: string; created_at: number }[], ask: vi.fn(async () => undefined) }));
vi.mock('@repo/ui', () => ({
	chatDB: { getMessageWindowForChat: async () => ({ messages: h.messages }) },
	chatSyncService: { refreshChatActivity: h.ask }
}));
import { ASK_AGAIN_MS, watchWorking } from './stillWorking';

const question = { role: 'user', content: 'Make an image of a red fox', status: 'synced', created_at: 1 };
const answer = { role: 'assistant', content: 'Here is your fox.', status: 'synced', created_at: 2 };
const note = { role: 'system', content: 'Call ended', status: 'synced', created_at: 3 };

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
	watchWorking(new Set());
	vi.useRealTimers();
	h.ask.mockClear();
});

it('asks the server again when the answer is there, also behind the note of a call, and stops when the chat is done', async () => {
	h.messages = [note, question, answer];
	watchWorking(new Set(['fox']));
	await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS);
	expect(h.ask).toHaveBeenCalledTimes(1);
	watchWorking(new Set());
	await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS * 3);
	expect(h.ask).toHaveBeenCalledTimes(1);
});

it.each([['the question waits', [question]], ['the answer is being written', [question, { ...answer, status: 'streaming' }]]])('does not ask while %s', async (_, messages) => {
	h.messages = messages;
	watchWorking(new Set(['fox']));
	await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS * 3);
	expect(h.ask).not.toHaveBeenCalled();
});
