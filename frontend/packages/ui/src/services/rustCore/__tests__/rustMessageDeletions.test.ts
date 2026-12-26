/** Catch-up of deletions made while this device was away: paging, account scope, failure. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';

type Row = { chat_id: string; message_id: string; role: string; status: string; encrypted_content: string };
const state = vi.hoisted(() => ({
	identity: 'account-a' as string | null, plans: [] as unknown[], asked: [] as Array<Record<string, unknown>>,
	applied: [] as unknown[][], failApply: false,
}));
const profile = vi.hoisted(() => ({ store: null as unknown as import('svelte/store').Writable<{ user_id: string }> }));

vi.mock('../../../config/api', () => ({ getApiEndpoint: (path: string) => `https://api.example.org${path}` }));
vi.mock('../../../stores/userProfile', () => ({ get userProfile() { return profile.store; } }));
vi.mock('../../workspaceQueryCache', () => ({ getWorkspaceCacheIdentity: () => state.identity }));
vi.mock('../sync/syncUnitClient', () => ({
	syncCall: vi.fn(async (_op: string, input: Record<string, unknown>) => (state.asked.push(input), state.plans.shift())),
}));
vi.mock('../../messageDeletionApply', () => ({
	applyMessageDeletion: vi.fn(async (_service: unknown, ...rest: unknown[]) => {
		if (state.failApply) throw new Error('storage');
		state.applied.push(rest);
	}),
}));
vi.mock('../../embedStore', () => ({
	embedStore: {
		getEmbedsByHashedChatId: async () => [
			{ embed_id: 'own', hashed_message_id: 'h:m1' }, { embed_id: 'shared', hashed_message_id: 'h:m1' },
			{ embed_id: 'of another message', hashed_message_id: 'h:m2' },
		],
		isEmbedUsedByOtherChats: async (hash: string) => hash === 'h:shared',
	},
}));
vi.mock('../../../message_parsing/utils', () => ({ computeSHA256: async (text: string) => `h:${text}` }));
let rows: Row[] = [];
/** The two calls of IndexedDB the adapter uses: an index of one chat, walked by a cursor. */
const cursorOver = (chatId: string) => {
	const found = rows.filter((row) => row.chat_id === chatId);
	const request = { result: null as unknown, onsuccess: null as (() => void) | null };
	const step = () => queueMicrotask(() => {
		const value = found.shift();
		request.result = value ? { value, continue: step } : null;
		request.onsuccess?.();
	});
	step();
	return request;
};
vi.stubGlobal('IDBKeyRange', { only: (chatId: string) => chatId });
vi.mock('../../db', () => ({ chatDB: { getTransaction: async () => ({ objectStore: () => ({ index: () => ({ openCursor: cursorOver }) }) }) } }));

const service = {} as Parameters<typeof import('../sync/rustMessageDeletions').catchUpMessageDeletions>[0];
const answers = (...pages: Array<unknown>) => {
	const fetched: string[] = [];
	vi.stubGlobal('fetch', vi.fn(async (url: string) => {
		fetched.push(url);
		const page = pages.shift();
		return { ok: page !== undefined, status: 503, json: async () => page };
	}));
	return fetched;
};
const page = { deletions: [{ chat_id: 'c1', hashed_message_id: 'x' }], has_more: false, next_cursor: 'p1' };

describe('messages deleted while the device was away', () => {
	beforeEach(() => {
		profile.store = writable({ user_id: 'a' });
		Object.assign(state, { identity: 'account-a', plans: [], asked: [], applied: [], failApply: false });
		localStorage.clear();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		rows = [
			{ chat_id: 'c1', message_id: 'm1', role: 'assistant', status: 'synced', encrypted_content: 'cipher' },
			{ chat_id: 'c2', message_id: 'm3', role: 'user', status: 'synced', encrypted_content: 'cipher' },
		];
	});

	// contract-test: supporting surface=gui.web assertions=sync.deletion.offline-device-catches-up
	it('reads page after page, removes what the core names and goes on from there next time', async () => {
		const { catchUpMessageDeletions } = await import('../sync/rustMessageDeletions');
		const fetched = answers(page, page, page);
		state.plans = [
			{ remove: [{ chatId: 'c1', messageId: 'm1' }], cursor: 'p1', more: true },
			{ remove: [], cursor: 'p2', more: false }, { remove: [], cursor: 'p2', more: false },
		];
		await catchUpMessageDeletions(service);
		expect(state.applied).toEqual([['c1', 'm1', ['own']]]);
		expect(state.asked[0].rows).toEqual([{ chat_id: 'c1', message_id: 'm1', role: 'assistant', status: 'synced' }]);
		await catchUpMessageDeletions(service);
		expect(fetched.map((url) => new URL(url).searchParams.get('cursor'))).toEqual([null, 'p1', 'p2']);
	});

	// contract-test: supporting surface=gui.web assertions=sync.deletion.offline-device-catches-up
	it('starts at the beginning for another account and never applies a page to it', async () => {
		const { catchUpMessageDeletions } = await import('../sync/rustMessageDeletions');
		state.plans = [{ remove: [], cursor: 'p1', more: false }, { remove: [], cursor: 'p9', more: false }];
		const fetched = answers(page, page);
		await catchUpMessageDeletions(service);
		profile.store.set({ user_id: 'b' });
		state.identity = 'account-b';
		await catchUpMessageDeletions(service);
		expect(new URL(fetched[1]).searchParams.get('cursor')).toBeNull();
		vi.stubGlobal('fetch', vi.fn(async () => { state.identity = 'account-c'; return { ok: true, json: async () => page }; }));
		await catchUpMessageDeletions(service);
		expect(state.asked).toHaveLength(2);
		expect(state.applied).toEqual([]);
	});

	// contract-test: supporting surface=gui.web assertions=sync.deletion.offline-device-catches-up
	it('keeps its place when the list cannot be read or a removal failed', async () => {
		const { catchUpMessageDeletions } = await import('../sync/rustMessageDeletions');
		answers();
		await catchUpMessageDeletions(service);
		state.failApply = true;
		state.plans = [{ remove: [{ chatId: 'c1', messageId: 'm1' }], cursor: 'p1', more: false }];
		answers(page);
		await catchUpMessageDeletions(service);
		expect(localStorage.length).toBe(0);
	});
});
