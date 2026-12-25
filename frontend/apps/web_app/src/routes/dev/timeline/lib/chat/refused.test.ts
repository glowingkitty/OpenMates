// contract-test-file: tooling
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	error: (_payload: unknown): void => {},
	taken: (_e: Event): void => {},
	status: vi.fn(),
	reconnect: vi.fn(),
	toast: vi.fn(),
	quiet: vi.fn(),
	page: '/dev/timeline',
	thread: { chatId: 'chat' as string | null }
}));
vi.mock('@repo/ui', () => ({
	webSocketService: { on: (_type: string, fn: typeof h.error) => (h.error = fn), forceReconnect: h.reconnect },
	chatSyncService: { addEventListener: (_type: string, fn: typeof h.taken) => (h.taken = fn) },
	chatDB: { updateMessageStatus: h.status }
}));
vi.mock('../input/inputState.svelte', () => ({ showToast: h.toast }));
vi.mock('../input/quietNotices', () => ({
	here: () => h.page,
	keepQuiet: (texts: string[]) => {
		h.quiet(texts);
		return { taken: () => [], end: () => {} };
	}
}));
vi.mock('./thread.svelte', () => ({ thread: h.thread }));

import { NO_ANSWER_MS, sendAgain, wasRefused } from './refused.svelte';

const refuse = (more: Record<string, unknown> = {}): void =>
	h.error({ message: 'Failed to process message due to cache error.', chat_id: 'chat', message_id: 'question', ...more });
const take = (): void => h.taken(new CustomEvent('aiTaskInitiated', { detail: { user_message_id: 'question' } }));

beforeEach(() => {
	vi.useFakeTimers();
	take();
	h.status.mockReset().mockResolvedValue(undefined);
	h.reconnect.mockReset();
	h.toast.mockReset();
	h.quiet.mockReset();
	h.page = '/dev/timeline';
	h.thread.chatId = 'chat';
});
afterEach(() => vi.useRealTimers());

it('a refused question says so in its opened chat, elsewhere a notice does, and never two at once', () => {
	refuse();
	expect(wasRefused('question')).toBe(true);
	expect(h.toast).not.toHaveBeenCalled();
	take();
	h.thread.chatId = null;
	refuse();
	refuse();
	expect(h.toast).toHaveBeenCalledOnce();
	expect(h.quiet).toHaveBeenLastCalledWith(['Server error: Failed to process message due to cache error.']);
});

it('leaves the notices of every other page alone', () => {
	h.page = '/';
	h.thread.chatId = null;
	refuse();
	expect(h.quiet).not.toHaveBeenCalled();
	expect(h.toast).not.toHaveBeenCalled();
});

it('other errors of the server are no refused question', () => {
	refuse({ message: 'Embed not found' });
	refuse({ message_id: undefined });
	h.error(null);
	expect(wasRefused('question')).toBe(false);
	expect(h.quiet).not.toHaveBeenCalled();
});

it('two taps send the stored message once, over a new connection', async () => {
	refuse();
	await Promise.all([sendAgain('question'), sendAgain('question')]);
	expect(h.status).toHaveBeenCalledExactlyOnceWith('question', 'waiting_for_internet');
	expect(h.reconnect).toHaveBeenCalledOnce();
	expect(wasRefused('question')).toBe(false);
});

it('says it again when nothing comes back, but not once an answer has started', async () => {
	refuse();
	await sendAgain('question');
	vi.advanceTimersByTime(NO_ANSWER_MS);
	expect(wasRefused('question')).toBe(true);
	await sendAgain('question');
	take();
	vi.advanceTimersByTime(NO_ANSWER_MS);
	expect(wasRefused('question')).toBe(false);
});

it('says it again at once when it cannot be sent', async () => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	h.status.mockRejectedValue(new Error('storage closed'));
	refuse();
	await sendAgain('question');
	expect(wasRefused('question')).toBe(true);
	expect(h.reconnect).not.toHaveBeenCalled();
});
