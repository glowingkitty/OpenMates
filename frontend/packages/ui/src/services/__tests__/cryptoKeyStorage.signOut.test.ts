// Signing out removes the master key as before, and with it the timeline's kept card pictures.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMasterKey, getMasterKey, saveMasterKey, wasStayLoggedIn } from '../cryptoKeyStorage';
import { getWorkspaceCacheEpoch } from '../workspaceCacheLifecycle';

type Handler = (() => void) | null;
const keys = new Map<string, unknown>();
const deleted: string[] = [];

/** The few parts of a browser database the key storage uses. */
function keyDatabase() {
	const answer = (result: unknown) => {
		const request = { result, error: null, onsuccess: null as Handler, onerror: null as Handler };
		queueMicrotask(() => request.onsuccess?.());
		return request;
	};
	const store = {
		get: (id: string) => answer(keys.get(id)),
		put: (value: unknown, id: string) => (keys.set(id, value), answer(undefined)),
		delete: (id: string) => (keys.delete(id), answer(undefined))
	};
	const transaction = () => {
		const running = { objectStore: () => store, oncomplete: null as Handler, onerror: null as Handler };
		setTimeout(() => running.oncomplete?.(), 0);
		return running;
	};
	return { transaction, close: vi.fn(), objectStoreNames: { contains: () => true } };
}

describe('signing out', () => {
	beforeEach(() => {
		keys.clear();
		deleted.length = 0;
		vi.mocked(indexedDB.open).mockImplementation((() => {
			const request = { result: keyDatabase(), onsuccess: null as Handler };
			queueMicrotask(() => request.onsuccess?.());
			return request;
		}) as never);
		// The deletion never answers: another tab may still hold the pictures open.
		vi.mocked(indexedDB.deleteDatabase).mockImplementation(((name: string) => (deleted.push(name), {})) as never);
	});

	// contract-test: tooling
	it('removes the key, its flags and the kept card pictures, and does not wait for the pictures', async () => {
		await saveMasterKey({ type: 'secret' } as CryptoKey, true);
		expect(keys.size).toBe(1);
		expect(deleted).toEqual([]);
		const epoch = getWorkspaceCacheEpoch();

		await clearMasterKey();

		expect(keys.size).toBe(0);
		expect(await getMasterKey()).toBeNull();
		expect(wasStayLoggedIn()).toBe(false);
		expect(getWorkspaceCacheEpoch()).toBe(epoch + 1);
		expect(deleted).toEqual(['timeline_card_pictures']);
	});
});
