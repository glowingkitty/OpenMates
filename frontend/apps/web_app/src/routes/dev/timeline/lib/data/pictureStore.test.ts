// contract-test-file: tooling
/** Unit tests of the kept card pictures: which chats may leave one here, and when it goes again. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (() => void) | null;
type Row = { id: string; version: string; used: number; data: string };

const world = vi.hoisted(() => ({
	rows: new Map<string, { id: string; version: string; used: number; data: string }>(),
	chats: new Map<string, Record<string, unknown>>(),
	epoch: 0,
	key: true,
	/** Runs while a picture is being encrypted. */
	meanwhile: null as (() => void | Promise<void>) | null,
	sync: new EventTarget(),
	synced: [] as ((state: { initialSyncCompleted: boolean }) => void)[]
}));

vi.mock('@openmates/ui/src/services/db', () => ({ chatDB: { getChat: async (id: string) => world.chats.get(id) ?? null } }));
vi.mock('@openmates/ui/src/services/chatSyncService', () => ({ chatSyncService: world.sync }));
vi.mock('@openmates/ui/src/stores/phasedSyncStateStore', () => ({
	phasedSyncState: { subscribe: (run: (state: { initialSyncCompleted: boolean }) => void) => (world.synced.push(run), () => {}) }
}));
vi.mock('./accountScope', () => ({ onAccountChange: () => () => {} }));
vi.mock('@openmates/ui/src/services/workspaceCacheLifecycle', () => ({ getWorkspaceCacheEpoch: () => world.epoch }));
vi.mock('@openmates/ui/src/services/cryptoService', () => ({
	getKeyFromStorage: async () => (world.key ? {} : null),
	encryptWithMasterKey: async (plain: string) => {
		await world.meanwhile?.();
		return btoa(plain);
	},
	decryptWithMasterKey: async (data: string) => atob(data)
}));

/** The few parts of a browser database the store uses. */
function database() {
	const answer = (result?: unknown) => {
		const request = { result, error: null, onsuccess: null as Handler, onerror: null as Handler };
		queueMicrotask(() => request.onsuccess?.());
		return request;
	};
	const { rows } = world;
	const byUse = (): Row[] => [...rows.values()].sort((a, b) => a.used - b.used);
	const objectStore = () => ({
		get: (id: string) => answer(rows.get(id)),
		put: (row: Row) => (rows.set(row.id, row), answer()),
		delete: (id: string) => (rows.delete(id), answer()),
		clear: () => (rows.clear(), answer()),
		count: () => answer(rows.size),
		getAllKeys: () => answer([...rows.keys()]),
		index: () => ({ getAll: () => answer(byUse()), getAllKeys: (_: null, n: number) => answer(byUse().slice(0, n).map((r) => r.id)) })
	});
	return { transaction: () => ({ objectStore }) };
}
vi.stubGlobal('window', new EventTarget());
vi.stubGlobal('indexedDB', {
	open: () => {
		const request = { result: database(), onsuccess: null as Handler };
		queueMicrotask(() => request.onsuccess?.());
		return request;
	}
});

const { forgetGone, keepPicture, keptPicture } = await import('./pictureStore');
const words = { message: 'Which bridge is this?' };
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
	world.rows.clear();
	world.chats.clear();
	world.key = true;
	world.meanwhile = null;
	world.chats.set('own', { chat_id: 'own' });
});

describe('kept card pictures', () => {
	// contract-test: tooling
	it('keeps the picture of an ordinary chat, unreadable, and gives it back', async () => {
		await keepPicture('own', 3, words);
		expect(JSON.stringify([...world.rows.values()])).not.toContain('bridge');
		expect(await keptPicture('own', 3)).toEqual({ picture: words, current: true });
	});

	// contract-test: tooling
	it.each([
		['hidden', { is_hidden: true }],
		['locked', { is_hidden_candidate: true }],
		['temporary', { is_incognito: true }],
		['shared by somebody else', { is_shared_by_others: true }],
		['of a team', { team_id: 'team' }]
	])('keeps nothing of a chat that is %s', async (_, flags) => {
		world.chats.set('other', { chat_id: 'other', ...flags });
		await keepPicture('other', 1, words);
		await keepPicture('unknown', 1, words);
		expect(world.rows.size).toBe(0);
	});

	// contract-test: tooling
	it('removes it when the chat is deleted or hidden on this device', async () => {
		world.chats.set('second', { chat_id: 'second' });
		await keepPicture('own', 1, words);
		await keepPicture('second', 1, words);
		world.sync.dispatchEvent(new CustomEvent('chatDeleted', { detail: { chat_id: 'own' } }));
		await settled();
		expect([...world.rows.keys()]).toEqual(['second']);
		window.dispatchEvent(new CustomEvent('chatHidden', { detail: { chat_id: 'second' } }));
		await settled();
		expect(world.rows.size).toBe(0);
	});

	// contract-test: tooling
	it('writes nothing when the chat is deleted or the account signs out during saving', async () => {
		world.meanwhile = () => {
			world.sync.dispatchEvent(new CustomEvent('chatDeleted', { detail: { chat_id: 'own' } }));
		};
		await keepPicture('own', 1, words);
		await settled();
		expect(world.rows.size).toBe(0);
		world.meanwhile = () => {
			world.epoch += 1;
		};
		await keepPicture('own', 1, words);
		expect(world.rows.size).toBe(0);
	});

	// contract-test: tooling
	it('removes after the first sync what was deleted or locked elsewhere, and only that', async () => {
		for (const id of ['deleted', 'locked']) world.chats.set(id, { chat_id: id });
		for (const id of ['own', 'deleted', 'locked']) await keepPicture(id, 1, words);
		world.chats.delete('deleted');
		world.chats.set('locked', { chat_id: 'locked', is_hidden_candidate: true });

		world.key = false;
		await forgetGone();
		expect(world.rows.size).toBe(3);

		world.key = true;
		for (const run of world.synced) run({ initialSyncCompleted: true });
		await settled();
		expect([...world.rows.keys()]).toEqual(['own']);
	});

	// contract-test: tooling
	it('removes what earlier versions left behind of chats that are long gone, in any format', async () => {
		await keepPicture('own', 1, words);
		world.rows.set('gone', { id: 'gone', version: '4:7', used: 1, data: btoa('{}') });
		world.rows.set('gone long ago', { id: 'gone long ago', version: '2:7', used: 0, data: 'unreadable' });
		await forgetGone();
		expect([...world.rows.keys()]).toEqual(['own']);
	});
});
