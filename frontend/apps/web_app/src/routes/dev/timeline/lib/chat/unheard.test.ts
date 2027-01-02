// contract-test-file: tooling
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

type Row = { chat_id: string; message_id: string; role: string; status: string };
const h = vi.hoisted(() => ({
	confirmed: (_payload: unknown): void => {},
	on: {} as Record<string, (e: Event) => void>,
	rows: [] as Row[],
	refused: vi.fn()
}));
vi.mock('@repo/ui', () => ({
	webSocketService: { on: (_type: string, fn: typeof h.confirmed) => (h.confirmed = fn), addEventListener: () => {} },
	chatSyncService: { addEventListener: (type: string, fn: (e: Event) => void) => (h.on[type] = fn) }
}));
vi.mock('@openmates/ui/src/services/incognitoChatService', () => ({
	incognitoChatService: { getAllChats: async () => [{ chat_id: 'c' }], getMessagesForChat: async () => h.rows }
}));
vi.mock('@openmates/ui/src/services/messagesInPreparation', () => ({ isMessageInPreparation: (id: string) => id === 'checked' }));
vi.mock('./refused.svelte', () => ({ refusedNow: h.refused }));

import { SETTLE_MS } from './unheard';

const row = (message_id: string, role = 'user', status = 'sending'): Row => ({ chat_id: 'c', message_id, role, status });
const reconnect = (): Promise<unknown> => {
	h.on.webSocketConnected(new CustomEvent('webSocketConnected'));
	return vi.advanceTimersByTimeAsync(0);
};
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(SETTLE_MS);

beforeEach(() => {
	vi.useFakeTimers();
	h.refused.mockReset();
});
afterEach(() => vi.useRealTimers());

it('a question the server never confirmed says so after the new connection has settled, and not earlier', async () => {
	h.rows = [row('lost')];
	await reconnect();
	await vi.advanceTimersByTimeAsync(SETTLE_MS - 1);
	expect(h.refused).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(h.refused).toHaveBeenCalledExactlyOnceWith('lost', 'c');
});

it('confirmed, answered, waiting and still checked questions are left alone', async () => {
	h.confirmed({ message_id: 'confirmed' });
	h.on.aiTaskInitiated(new CustomEvent('aiTaskInitiated', { detail: { user_message_id: 'begun' } }));
	h.rows = [row('answered'), row('a', 'assistant', 'synced'), row('confirmed'), row('begun'), row('waits', 'user', 'waiting_for_internet'), row('checked')];
	await reconnect();
	await settle();
	expect(h.refused).not.toHaveBeenCalled();
});

it('a question the app itself brings over the new connection is not called lost', async () => {
	h.rows = [row('resent')];
	await reconnect();
	h.confirmed({ message_id: 'resent' });
	await settle();
	expect(h.refused).not.toHaveBeenCalled();
});

it('a question asked after the reconnect is not meant', async () => {
	h.rows = [row('old')];
	await reconnect();
	h.rows = [row('old'), row('new')];
	await settle();
	expect(h.refused).toHaveBeenCalledExactlyOnceWith('old', 'c');
});
