// contract-test-file: tooling
import { beforeEach, expect, it, vi } from 'vitest';

const messages = vi.hoisted(() => vi.fn());
vi.mock('@repo/ui', () => ({ chatDB: { getMessagesForChat: messages } }));
vi.mock('@openmates/ui/src/services/incognitoChatService', () => ({ incognitoChatService: { has: (id: string) => id === 'incognito' } }));

const device = new Map<string, string>();
const tab = new Map<string, string>();
const storage = (place: Map<string, string>) => ({
	getItem: (key: string) => place.get(key) ?? null,
	setItem: (key: string, value: string) => void place.set(key, value),
	removeItem: (key: string) => void place.delete(key)
});
vi.stubGlobal('localStorage', storage(device));
vi.stubGlobal('sessionStorage', storage(tab));
/** The page as it comes up on the next visit. */
const visit = () => {
	vi.resetModules();
	return import('./unsent.svelte');
};
beforeEach(() => {
	device.clear();
	tab.clear();
	messages.mockReset();
});

it('a question that was not sent is still known on the next visit, also while it is being sent again', async () => {
	const first = await visit();
	const told = vi.fn();
	first.onUnsentChange(told);
	first.noteUnsent('question', 'chat');
	expect(told).toHaveBeenCalledOnce();
	first.sendingAgain('question');
	expect([first.isUnsent('question'), first.hasUnsent('chat')]).toEqual([false, false]);
	const next = await visit();
	expect([next.isUnsent('question'), next.hasUnsent('chat'), next.hasUnsent('other')]).toEqual([true, true, false]);
	next.forgetUnsent('question');
	expect((await visit()).hasUnsent('chat')).toBe(false);
	expect(device.size).toBe(0);
});

// contract-test: supporting surface=gui.web assertions=incognito-chats.storage.tab-only
it('a question of an Incognito chat is noted in its tab alone, also after a reload', async () => {
	(await visit()).noteUnsent('secret', 'incognito');
	const next = await visit();
	expect(next.isUnsent('secret')).toBe(true);
	next.noteUnsent('question', 'chat');
	expect([...device.values()]).toEqual([JSON.stringify([['question', 'chat']])]);
	next.forgetUnsent('secret');
	expect(tab.size).toBe(0);
});

it('forgets a question that was answered elsewhere, and only that one', async () => {
	const { noteUnsent, forgetAnswered, isUnsent } = await visit();
	for (const id of ['answered', 'open', 'unread']) noteUnsent(id, `chat of ${id}`);
	messages.mockImplementation(async (chat: string) => {
		if (chat === 'chat of unread') return [];
		const id = chat.slice('chat of '.length);
		const before = { message_id: 'before', role: 'assistant', created_at: 1 };
		const after = { message_id: 'after', role: 'assistant', created_at: 3 };
		return [before, { message_id: id, role: 'user', created_at: 2 }, ...(id === 'answered' ? [after] : [])];
	});
	await forgetAnswered();
	expect(['answered', 'open', 'unread'].map(isUnsent)).toEqual([false, true, true]);
});

it('starts empty when what was kept cannot be read', async () => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	device.set('openmates_timeline_unsent', '{');
	expect((await visit()).hasUnsent('chat')).toBe(false);
	expect(warn).toHaveBeenCalledOnce();
});
