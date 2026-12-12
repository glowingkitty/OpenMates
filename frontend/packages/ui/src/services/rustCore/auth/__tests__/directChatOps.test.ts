// contract-test-file: tooling
// Worker host of the web Direct-chat keys: one unlocked identity per account, forwarding only. The crypto is
// pinned by packages/openmates-rust/src/client/direct_web_tests.rs and the wasm binding tests.
import { describe, expect, it, vi } from 'vitest';
import { createDirectChatHost, type RustDirectChat } from '../directChatOps';

function chat(overrides: Partial<RustDirectChat> = {}): RustDirectChat {
	return {
		key_id: () => 'key', public_key: () => 'pub', pq_key_id: () => 'pq', own_hash: () => 'hash',
		open_chat_key: vi.fn(() => new Uint8Array(32)), open_envelope: vi.fn(() => new Uint8Array(32).fill(5)),
		seal_new_chat: vi.fn(() => ({ chat_id: 'c', body_json: '{}', chat_key: () => new Uint8Array(32).fill(1), free: vi.fn() })),
		verify_created: vi.fn(), plan_upgrade: vi.fn(() => '{"step":"done"}'), verify_upgrade: vi.fn(), free: vi.fn(), ...overrides,
	};
}
const master = {} as CryptoKey;
const unlock = (record = '{"a":1}') => ({ master, accountId: 'alice', record });
function host(instance = chat()) {
	const open = vi.fn(async () => instance);
	const enrolment_bodies = vi.fn(async () => '{"identity":null,"pq":null}');
	return { instance, open, enrolment_bodies, host: createDirectChatHost({ WebDirectChat: { open, enrolment_bodies } }) };
}

describe('Direct-chat Worker host', () => {
	it('unlocks once per account record and returns only public identity facts', async () => {
		const { host: h, open } = host();
		expect(await h.run({ action: 'unlock', unlock: unlock() })).toEqual({ keyId: 'key', publicKey: 'pub', pqKeyId: 'pq', ownHash: 'hash' });
		await h.run({ action: 'envelope', unlock: unlock(), teamId: 't', chatId: 'c', envelope: 'OMDM2.x' });
		expect(open).toHaveBeenCalledTimes(1);
	});
	it('re-opens and frees the old identity when the record changes', async () => {
		const { host: h, open, instance } = host();
		await h.run({ action: 'unlock', unlock: unlock('{"a":1}') });
		await h.run({ action: 'unlock', unlock: unlock('{"a":2}') });
		expect(open).toHaveBeenCalledTimes(2);
		expect(instance.free).toHaveBeenCalledTimes(1);
	});
	it('forwards open/seal/verify/plan calls and frees the sealed handle', async () => {
		const { host: h, instance } = host();
		expect(await h.run({ action: 'envelope', unlock: unlock(), teamId: 't', chatId: 'c', envelope: 'OMDM2.x' })).toEqual(new Uint8Array(32).fill(5));
		expect(await h.run({ action: 'seal', unlock: unlock(), teamId: 't', recipientHash: 'r', recipient: '{}' })).toEqual({ chatId: 'c', body: '{}', chatKey: new Uint8Array(32).fill(1) });
		expect(await h.run({ action: 'plan_upgrade', unlock: unlock(), teamId: 't', row: '{}' })).toEqual({ step: 'done' });
		expect(await h.run({ action: 'verify_upgrade', unlock: unlock(), teamId: 't', v1Row: '{}', v2Row: '{}' })).toBe(true);
		expect(instance.verify_upgrade).toHaveBeenCalledWith('t', '{}', '{}');
	});
	it('passes enrolment through without unlocking and lets Rust refusals surface unchanged', async () => {
		const { host: h, open, enrolment_bodies } = host(chat({ verify_created: vi.fn(() => { throw 'direct_chat'; }) }));
		expect(await h.run({ action: 'enrolment', master, record: null })).toBe('{"identity":null,"pq":null}');
		expect(enrolment_bodies).toHaveBeenCalledWith(master, undefined);
		expect(open).not.toHaveBeenCalled();
		await expect(h.run({ action: 'verify_created', unlock: unlock(), teamId: 't', chatId: 'c', chat: '{}', chatKey: new Uint8Array(32) })).rejects.toBe('direct_chat');
	});
	it('reports unavailable without the binding and frees identities on dispose', async () => {
		await expect(createDirectChatHost({}).run({ action: 'unlock', unlock: unlock() })).rejects.toBe('unavailable');
		const { host: h, instance } = host();
		await h.run({ action: 'unlock', unlock: unlock() });
		h.dispose();
		expect(instance.free).toHaveBeenCalled();
	});
});
