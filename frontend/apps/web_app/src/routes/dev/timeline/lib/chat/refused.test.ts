// contract-test-file: tooling
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	error: (_payload: unknown): void => {},
	on: {} as Record<string, (e: Event) => void>,
	socket: {} as Record<string, () => void>,
	told: [] as string[],
	status: vi.fn(),
	reconnect: vi.fn(),
	toast: vi.fn(),
	quiet: vi.fn(),
	stored: { content: 'And how many people live there?' } as { content: string } | null,
	anew: vi.fn(),
	steps: [] as string[],
	save: vi.fn(),
	count: vi.fn(),
	rows: [] as { message_id: string; role: string }[],
	sendNew: vi.fn(),
	open: vi.fn(),
	nav: { open: null, freshCardId: undefined as string | undefined },
	page: '/dev/timeline',
	thread: { chatId: 'chat' as string | null }
}));
vi.mock('@repo/ui', () => ({
	webSocketService: { on: (_type: string, fn: typeof h.error) => (h.error = fn), addEventListener: (type: string, fn: () => void) => (h.socket[type] = fn), forceReconnect: h.reconnect },
	chatSyncService: {
		addEventListener: (type: string, fn: (e: Event) => void) => (h.on[type] = fn),
		dispatchEvent: () => true,
		sendDeleteMessage: async (chat: string, id: string) => void h.steps.push(`server forgets ${chat}/${id}`),
		sendNewMessage: h.sendNew
	},
	chatDB: { updateMessageStatus: h.status, getMessage: async () => h.stored, saveMessage: h.save, getChat: async () => ({ chat_id: 'chat', messages_v: 1 }), updateChat: h.count, getMessagesForChat: async () => h.rows }
}));
vi.mock('@openmates/ui/src/services/messageDeletionApply', () => ({
	applyMessageDeletion: async (_: unknown, chat: string, id: string) => void h.steps.push(`device forgets ${chat}/${id}`)
}));
vi.mock('../core/nav.svelte', () => ({ nav: h.nav, openChatOf: h.open }));
vi.mock('../input/send', () => ({ startNewChat: h.anew }));
vi.mock('../card/result', () => ({ embedIdsOf: ({ content }: { content: string }) => (content.includes('embed') ? ['photo'] : []), wordsOf: (words: string) => words }));
vi.mock('../input/inputState.svelte', () => ({ showToast: h.toast }));
vi.mock('../input/quietNotices', () => ({
	here: () => h.page,
	keepQuiet: (texts: string[]) => {
		h.quiet(texts);
		return { taken: () => h.told, end: () => {} };
	}
}));
vi.mock('@openmates/ui/src/services/incognitoPending', () => ({ setMessageStatus: (row: { message_id: string }, status: string) => h.status(row.message_id, status) }));
vi.mock('@openmates/ui/src/services/incognitoChatService', () => ({ incognitoChatService: { has: () => false } }));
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

it('a question refused while sending is paused says so too', () => {
	refuse({ message: 'Saved-chat sending is temporarily paused. Please retry shortly.' });
	expect(wasRefused('question')).toBe(true);
});

const DELETED = { code: 'chat_deleted', message: 'This chat was deleted. Please send your message in a new chat.' };

it.each([
	['the server says so', DELETED],
	['the check before it does not find the chat', { code: 'chat_not_found', message: REFUSED_CHECK }]
])('a tap asks a question into a deleted chat once in a new chat, never again in the old one: %s', async (_, how) => {
	refuse(how);
	expect(wasRefused('question')).toBe(true);
	h.open.mockReset();
	h.anew.mockReset().mockImplementation(async () => void (h.nav.freshCardId = 'new'));
	await Promise.all([sendAgain('question'), sendAgain('question')]);
	expect(h.anew).toHaveBeenCalledExactlyOnceWith(['And how many people live there?']);
	expect(h.open).toHaveBeenCalledExactlyOnceWith('new');
	expect(h.reconnect).not.toHaveBeenCalled();
	expect(wasRefused('question')).toBe(false);
});

it.each([
	['the new chat is refused as well', { content: 'And how many people live there?' }, 1],
	['a photo belongs to the deleted chat', { content: 'embed' }, 0]
])('goes on saying it when %s', async (_, stored, tries) => {
	refuse(DELETED);
	h.stored = stored;
	h.anew.mockReset().mockRejectedValue(new Error('offline'));
	await sendAgain('question');
	expect(h.anew).toHaveBeenCalledTimes(tries);
	expect(wasRefused('question')).toBe(true);
	expect(h.reconnect).not.toHaveBeenCalled();
});

const ENDED = { code: 'preflight_mismatch', message: REFUSED_CHECK, turn_ended_without_answer: true };

it('a question whose answer was given up is asked once under a new id, stored before the old one leaves', async () => {
	h.stored = { content: 'And how many people live there?' };
	h.steps.length = 0;
	h.save.mockReset().mockImplementation(async () => void h.steps.push('stored'));
	h.sendNew.mockReset().mockImplementation(async () => void h.steps.push('sent'));
	refuse(ENDED);
	expect(wasRefused('question')).toBe(true);
	await Promise.all([sendAgain('question'), sendAgain('question')]);
	expect(h.steps).toEqual(['stored', 'device forgets chat/question', 'server forgets chat/question', 'sent']);
	const again = h.sendNew.mock.calls[0][0];
	expect(again).toMatchObject({ chat_id: 'chat', role: 'user', content: 'And how many people live there?', preserve_draft: true });
	expect(again.message_id).not.toBe('question');
	expect(h.save).toHaveBeenCalledExactlyOnceWith(again);
	// Else the question would go out as the first one of a new chat, which the server refuses.
	expect(h.count).toHaveBeenCalledExactlyOnceWith({ chat_id: 'chat', messages_v: 2 });
	expect(h.reconnect).not.toHaveBeenCalled();
	expect(wasRefused('question')).toBe(false);
});

it.each([
	['begins the chat anew when it was its only message', [], true],
	['keeps its place behind earlier messages', [{ message_id: 'earlier', role: 'assistant' }], undefined]
])('a question asked anew %s, and says so when it does not leave', async (_, earlier, over) => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	h.stored = { content: 'And how many people live there?' };
	h.rows = [...earlier, { message_id: 'question', role: 'user' }];
	h.save.mockReset();
	h.sendNew.mockReset().mockRejectedValue(new Error('not ready'));
	refuse(ENDED);
	await sendAgain('question');
	const again = h.sendNew.mock.calls[0][0];
	expect(again.starts_chat_over).toBe(over);
	expect(wasRefused('question')).toBe(false);
	expect(wasRefused(again.message_id)).toBe(true);
	expect(h.status).toHaveBeenLastCalledWith(again.message_id, 'waiting_for_internet');
});

it.each([
	['it cannot be stored again', 'And how many people live there?', 1],
	['it has files, which would be deleted with it', 'embed', 0]
])('a question whose answer was given up stays and goes on saying it when %s', async (_, content, tries) => {
	vi.spyOn(console, 'error').mockImplementation(() => {});
	h.stored = { content };
	h.steps.length = 0;
	h.save.mockReset().mockRejectedValue(new Error('storage closed'));
	h.sendNew.mockReset();
	refuse(ENDED);
	await sendAgain('question');
	expect(h.save).toHaveBeenCalledTimes(tries);
	expect(h.steps).toEqual([]);
	expect(h.sendNew).not.toHaveBeenCalled();
	expect(wasRefused('question')).toBe(true);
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

it('a refusal is still heard after signing out and in again', () => {
	h.error = () => {};
	h.socket.handlers_cleared();
	refuse();
	expect(wasRefused('question')).toBe(true);
});
