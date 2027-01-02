// contract-test-file: tooling
/** Unit tests of the kept card pictures: which chats may leave one here, and when it goes again. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (() => void) | null;
type Row = { id: string; version: string; used: number; data: string; words?: number };

const world = vi.hoisted(() => ({
	rows: new Map<string, { id: string; version: string; used: number; data: string; words?: number }>(),
	chats: new Map<string, Record<string, unknown>>(),
	epoch: 0,
	key: true,
	/** Runs while a picture is being encrypted. */
	meanwhile: null as (() => void | Promise<void>) | null,
	sync: new EventTarget(),
	synced: [] as ((state: { initialSyncCompleted: boolean }) => void)[],
	/** Answers that were really deleted. */
	deleted: new Set<string>(),
	/** What the server says about a photo. */
	there: new Map<string, boolean | undefined>()
}));

vi.mock('@openmates/ui/src/services/db', () => ({ chatDB: {
		getChat: async (id: string) => world.chats.get(id) ?? null
	} }));
vi.mock('@openmates/ui/src/services/chatSyncService', () => ({ chatSyncService: world.sync }));
vi.mock('@openmates/ui/src/stores/phasedSyncStateStore', () => ({
	phasedSyncState: { subscribe: (run: (state: { initialSyncCompleted: boolean }) => void) => (world.synced.push(run), () => {}) }
}));
vi.mock('./answerGone', () => ({ answerGone: async (_: string, picture: { answer?: string }) => !!picture.answer && world.deleted.has(picture.answer) }));
vi.mock('./cardPhoto', () => ({ MAX_COPY: 1000, photoThere: async (_: string, embedId: string) => world.there.get(embedId) }));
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

const { MAX_PHOTOS, eachKept, forgetGone, keepPhoto, keepPicture, keepTint, keptPicture, onPhotoGone } = await import('./pictureStore');
const words = { message: 'Which bridge is this?', unanswered: true };
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
	world.rows.clear();
	world.chats.clear();
	world.there.clear();
	world.deleted.clear();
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

	const photo = (embedId: string) => ({ real: { embedId, kind: 'image' as const } });
	const copy = 'data:image/webp;base64,c21hbGwgY29weQ==';
	const keepOne = async (id: string): Promise<void> => {
		world.chats.set(id, { chat_id: id });
		await keepPicture(id, 1, photo(`photo of ${id}`));
		await keepPhoto(id, `photo of ${id}`, { copy });
	};

	// contract-test: tooling
	it('keeps the copy of a photo unreadable, hands it over at the next start, and not for another photo', async () => {
		await keepOne('own');
		const stored = JSON.stringify([...world.rows.values()]);
		expect(stored).not.toContain('data:image');
		expect(stored).not.toContain('photo of own');
		const started = new Map<string, unknown>();
		await eachKept((id, picture) => started.set(id, picture));
		expect(started.get('own')).toEqual({ real: { embedId: 'photo of own', kind: 'image', copy } });

		await keepPicture('own', 2, photo('newer photo'));
		await keepPhoto('own', 'photo of own', { copy });
		expect(await keptPicture('own', 2)).toEqual({ picture: photo('newer photo'), current: true });
	});

	// contract-test: tooling
	it('keeps no copy of a hidden, locked, temporary, shared or team chat, and none that is too large', async () => {
		await keepPicture('own', 1, photo('a'));
		await keepPhoto('own', 'a', { copy: `data:${'x'.repeat(1000)}` });
		for (const flags of [{ is_hidden: true }, { is_hidden_candidate: true }, { is_incognito: true }, { is_shared_by_others: true }, { team_id: 'team' }]) {
			world.chats.set('own', { chat_id: 'own', ...flags });
			await keepPhoto('own', 'a', { copy });
		}
		expect([...world.rows.values()].filter((row) => 'photo' in row)).toEqual([]);
	});

	// contract-test: tooling
	it('removes the copy when a message is deleted, also while the copy is being saved, and says so', async () => {
		const told: string[] = [];
		onPhotoGone((id) => told.push(id));
		const deleted = (): void => void world.sync.dispatchEvent(new CustomEvent('messageDeleted', { detail: { chatId: 'own', messageId: 'm' } }));
		await keepOne('own');
		deleted();
		await settled();
		expect(world.rows.size).toBe(0);
		expect(told).toEqual(['own']);

		await keepPicture('own', 1, photo('a'));
		world.meanwhile = deleted;
		await keepPhoto('own', 'a', { copy });
		await settled();
		expect(world.rows.size).toBe(0);
	});

	// contract-test: tooling
	it('writes no copy when the account signs out while it is being saved', async () => {
		await keepPicture('own', 1, photo('a'));
		world.meanwhile = () => {
			world.epoch += 1;
			world.rows.clear();
		};
		await keepPhoto('own', 'a', { copy });
		expect(world.rows.size).toBe(0);
	});

	// contract-test: tooling
	it('asks after the first sync for every kept photo and removes what was deleted while this device was off', async () => {
		for (const id of ['own', 'deleted', 'offline']) await keepOne(id);
		world.there.set('photo of own', true).set('photo of deleted', false).set('photo of offline', undefined);
		for (const run of world.synced) {
			run({ initialSyncCompleted: false });
			run({ initialSyncCompleted: true });
		}
		await vi.waitFor(() => expect([...world.rows.keys()].sort()).toEqual(['offline', 'own']));
	});

	// contract-test: tooling
	it('keeps only the last seen copies, and a new colour leaves the copy in place', async () => {
		for (let n = 0; n <= MAX_PHOTOS; n++) {
			await keepOne(`chat ${n}`);
			const row = world.rows.get(`chat ${n}`);
			if (row) row.used = n;
		}
		expect(world.rows.size).toBe(MAX_PHOTOS);
		expect(world.rows.has('chat 0')).toBe(false);
		await keepTint('chat 5', 'project');
		expect((await keptPicture('chat 5', 1))?.picture).toEqual({ real: { embedId: 'photo of chat 5', kind: 'image', copy }, tint: 'project' });
	});

	it('makes a card again that showed the question of a finished answer or a list of its points', async () => {
		const seen: string[] = [];
		for (const old of [{ message: 'Which bridge is this?' }, { drawn: { layout: 'list' as const, titled: true, rows: [{ cells: ['Oak'] }] } }]) {
			await keepPicture('own', 3, old);
			await eachKept((id) => seen.push(id));
			expect(await keptPicture('own', 3)).toBeUndefined();
			await settled();
			expect(world.rows.size).toBe(0);
		}
		expect(seen).toEqual([]);
	});

	it('makes the words of an answer again that an older rule showed, and keeps the ones of today', async () => {
		const bubble = { drawn: { layout: 'answer' as const, heading: 'The Moon is about 384,400 km away' } };
		const steps = { drawn: { layout: 'steps' as const, titled: true, rows: [{ cells: ['Boil the pasta'] }, { cells: ['Fry the mushrooms'] }] } };
		for (const kept of [bubble, steps]) {
			await keepPicture('own', 3, kept);
			expect((await keptPicture('own', 3))?.picture).toEqual(kept);
			delete world.rows.get('own')!.words;
			expect(await keptPicture('own', 3)).toBeUndefined();
		}
	});

	it('removes the picture asked for an answer when that answer is gone, also after a time without this page', async () => {
		const asked = { drawn: { layout: 'results' as const, info: { template: 'fact', about: 'Bridge', answer: 'Oak' } as never }, answer: 'answer' };
		world.chats.set('other', { chat_id: 'other' });
		await keepPicture('own', 3, asked);
		await keepPicture('other', 3, words);
		expect([...world.rows.values()].every((row) => !JSON.stringify(row).includes('Bridge'))).toBe(true);

		world.synced.forEach((run) => run({ initialSyncCompleted: false }));
		world.synced.forEach((run) => run({ initialSyncCompleted: true }));
		await settled();
		expect([...world.rows.keys()].sort(), 'the answer is still there').toEqual(['other', 'own']);

		world.deleted.add('answer');
		world.synced.forEach((run) => run({ initialSyncCompleted: false }));
		world.synced.forEach((run) => run({ initialSyncCompleted: true }));
		await settled();
		expect([...world.rows.keys()]).toEqual(['other']);
	});
});
