// A finished embed the device received is readable locally at once, however slow the server upload is.
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
	const unit = { request: vi.fn(async (name: string, args?: { payload?: { embed_id: string } }) => {
		if (name === 'prepareStreamCompletion') {
			const id = args?.payload?.embed_id;
			return { embed_ref_registration: null, child_ref_embed_ids: [], local_entry: { contentRef: `embed:${id}` },
				store_payload: { embed_id: id }, server_keys: null };
		}
		return null;
	}) };
	return { unit, upload: vi.fn(() => new Promise<boolean>(() => {})), ready: vi.fn(), updated: vi.fn() };
});

vi.mock('../embedWriteSession', () => ({ rustEmbedWriter: async () => ({ unit: h.unit }), rustGuestEmbedWriter: vi.fn() }));
vi.mock('../../crypto/webCryptoClient', () => ({ rustWebCrypto: () => ({}) }));
vi.mock('../../../db', () => ({ chatDB: { getChat: async () => null } }));
vi.mock('../../../encryption/ChatKeyManager', () => ({ chatKeyManager: { getKeySync: () => new Uint8Array(32), getKey: async () => new Uint8Array(32) } }));
vi.mock('../../../../message_parsing/utils', () => ({ computeSHA256: async () => 'hash' }));
vi.mock('../embedDataClient', () => ({ rustEmbedData: () => undefined }));
vi.mock('../rustChildRevisionWrite', () => ({ childRevisionIO: vi.fn(), isChildRevisionEvent: () => false, runChildRevision: vi.fn() }));
vi.mock('../../../chatSyncServiceSenders', () => ({ sendStoreEmbedImpl: h.upload }));
vi.mock('../../../embedStore', () => ({
	embedStore: { registerEmbedRef: vi.fn(), removeFromMemoryCache: vi.fn(), clearUploadedFileSearchCache: vi.fn(), get: vi.fn() },
	embedAvailabilityVersion: { update: h.ready }
}));

vi.mock('../../../../data/embedRegistry.generated', async (original) => ({
	...(await original<Record<string, unknown>>()), normalizeEmbedType: (type: string) => type
}));

import { writeStreamedEmbedInRust } from '../rustStreamedEmbedWrite';

describe('streamed embed write, local first', () => {
	// contract-test: supporting surface=gui.web assertions=chats.persistence.client-encrypted
	it('makes ten finished child embeds readable while every upload still hangs', async () => {
		const service = { dispatchEvent: h.updated };
		const start = (i: number) => {
			const embedData = { embed_id: `c${i}`, parent_embed_id: 'p', chat_id: 'chat-1', type: 'website', status: 'finished', user_id: 'u', embed_ids: [] };
			writeStreamedEmbedInRust(service as never, embedData as never, {} as never, false).catch((e) => console.error('WRITEERR', String(e).slice(0, 300)));
		};
		// The first write loads the lazily imported modules; the other nine then arrive together.
		start(0);
		await vi.waitFor(() => expect(h.ready).toHaveBeenCalledTimes(1), { timeout: 20000 });
		for (let i = 1; i < 10; i++) {
			start(i);
			await vi.waitFor(() => expect(h.ready, `write ${i}`).toHaveBeenCalledTimes(i + 1), { timeout: 5000 });
		}
		await vi.waitFor(() => expect(h.ready).toHaveBeenCalledTimes(10), { timeout: 20000 });
		expect(h.updated).toHaveBeenCalledTimes(10);
		expect(h.upload).toHaveBeenCalledTimes(10);
	}, 30000);
});
