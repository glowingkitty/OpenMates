// contract-test-file: tooling
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	error: (_payload: unknown): void => {},
	on: {} as Record<string, (e: Event) => void>,
	told: [] as string[],
	status: vi.fn(),
	reconnect: vi.fn(),
	toast: vi.fn(),
	quiet: vi.fn(),
	page: '/dev/timeline',
	thread: { chatId: 'chat' as string | null }
}));
vi.mock('@repo/ui', () => ({
	webSocketService: { on: (_type: string, fn: typeof h.error) => (h.error = fn), forceReconnect: h.reconnect },
	chatSyncService: { addEventListener: (type: string, fn: (e: Event) => void) => (h.on[type] = fn) },
	chatDB: { updateMessageStatus: h.status }
}));
vi.mock('../input/inputState.svelte', () => ({ showToast: h.toast }));
vi.mock('../input/quietNotices', () => ({
	here: () => h.page,
	keepQuiet: (texts: string[]) => {
		h.quiet(texts);
		return { taken: () => h.told, end: () => {} };
	}
}));
vi.mock('./thread.svelte', () => ({ thread: h.thread }));

import { hideTechnical, NO_ANSWER_MS, sendAgain, wasRefused } from './refused.svelte';

const refuse = (more: Record<string, unknown> = {}): void =>
	h.error({ message: 'Failed to process message due to cache error.', chat_id: 'chat', message_id: 'question', ...more });
const take = (): void => h.on.aiTaskInitiated(new CustomEvent('aiTaskInitiated', { detail: { user_message_id: 'question' } }));
/** What the app does when the check before a question is refused: its own notice, the error, the question laid aside. */
const REFUSED_CHECK = 'Encrypted chat preflight was rejected.';
const refuseCheck = (shown = true): void => {
	if (shown) h.told.push(`Server error: ${REFUSED_CHECK}`);
	h.error({ code: 'version_conflict', message: REFUSED_CHECK, turn_id: 'turn' });
};
const layAside = (status = 'waiting_for_internet'): void =>
	h.on.messageStatusChanged(new CustomEvent('messageStatusChanged', { detail: { chatId: 'chat', messageId: 'question', status } }));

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

it('a question whose check was refused says so too, and the technical sentence is kept away', () => {
	const stop = hideTechnical();
	expect(h.quiet).toHaveBeenCalledWith(expect.arrayContaining([`Server error: ${REFUSED_CHECK}`]));
	h.thread.chatId = null;
	refuseCheck();
	layAside('sending');
	expect(wasRefused('question')).toBe(false);
	layAside();
	expect(wasRefused('question')).toBe(true);
	expect(h.toast).toHaveBeenCalledOnce();
	stop();
});

it('a question that only waits for the connection was not refused, nor one that a call tries again itself', () => {
	const stop = hideTechnical();
	layAside();
	refuseCheck(false);
	layAside();
	refuseCheck();
	vi.advanceTimersByTime(60_000);
	layAside();
	expect(wasRefused('question')).toBe(false);
	stop();
});

it('a check the app repeats by itself says nothing; refused again, the question says it was not sent', async () => {
	hideTechnical();
	refuseCheck();
	layAside('sending');
	expect(wasRefused('question')).toBe(false);
	refuseCheck();
	layAside('failed');
	expect(wasRefused('question')).toBe(true);
	await sendAgain('question');
	expect(h.status).toHaveBeenCalledExactlyOnceWith('question', 'waiting_for_internet');
});
