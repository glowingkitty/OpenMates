// contract-test-file: tooling
// Worker host of the web pairing receiver: handles, step forwarding, version validation, fail-closed cleanup. Crypto is pinned by
// packages/openmates-browser-bindings/src/browser_pair_receiver_tests.rs against the real approver.
import { describe, expect, it, vi } from 'vitest';
import { createPairReceiverHost, type RustPairReceiver } from '../pairReceiverOps';

function receiver(overrides: Partial<RustPairReceiver> = {}): RustPairReceiver & { abort: ReturnType<typeof vi.fn>; free: ReturnType<typeof vi.fn> } {
	return {
		secret: () => 's', hash: () => 'h', pq_public_key: () => 'pq',
		decline_offer: vi.fn(), start: vi.fn(() => 'ke1'), respond: vi.fn(() => 'ke3'),
		decrypt: vi.fn(() => JSON.stringify({ protocol_version: 3, user_id: 'u' })),
		abort: vi.fn(), free: vi.fn(), ...overrides,
	} as never;
}
function host(instance = receiver()) {
	const open = vi.fn(() => instance);
	return { instance, open, host: createPairReceiverHost({ WebPairReceiver: { open } }) };
}

describe('pair receiver Worker host', () => {
	it('opens with the v3 offer and returns the capability and public key', () => {
		const { host: h, open } = host();
		expect(h.run({ action: 'open', offerPq: true })).toEqual({ handle: expect.any(Number), secret: 's', hash: 'h', pqPublicKey: 'pq' });
		expect(open).toHaveBeenCalledWith(true);
	});
	it('forwards the steps, maps absent versions to undefined and frees after decrypt', () => {
		const { host: h, instance } = host();
		const { handle } = h.run({ action: 'open', offerPq: true }) as { handle: number };
		expect(h.run({ action: 'start', handle, fields: '{}', pin: 'ABC346' })).toBe('ke1');
		expect(h.run({ action: 'respond', handle, ke2: 'ke2', negotiated: 3 })).toBe('ke3');
		expect(instance.respond).toHaveBeenCalledWith('ke2', 3);
		h.run({ action: 'respond', handle, ke2: 'ke2', negotiated: null });
		expect(instance.respond).toHaveBeenLastCalledWith('ke2', undefined);
		expect(h.run({ action: 'decrypt', handle, encrypted: 'e', iv: 'i', pqCt: 'c', negotiated: 3 })).toEqual({ protocol_version: 3, user_id: 'u' });
		expect(instance.decrypt).toHaveBeenCalledWith('e', 'i', 'c', 3);
		expect(instance.free).toHaveBeenCalled();
		expect(() => h.run({ action: 'start', handle, fields: '{}', pin: 'x' })).toThrow('pair_receiver');
	});
	it('refuses a forged version before it reaches Rust', () => {
		const { host: h, instance } = host();
		const { handle } = h.run({ action: 'open', offerPq: false }) as { handle: number };
		expect(() => h.run({ action: 'respond', handle, ke2: 'k', negotiated: 4 })).toThrow('pair_receiver');
		expect(instance.respond).not.toHaveBeenCalled();
		expect(instance.abort).toHaveBeenCalled();
	});
	it('closes the exchange when a step fails and declines the offer on request', () => {
		const instance = receiver({ respond: vi.fn(() => { throw 'pair_receiver'; }) });
		const { host: h } = host(instance);
		const { handle } = h.run({ action: 'open', offerPq: true }) as { handle: number };
		h.run({ action: 'decline', handle });
		expect(instance.decline_offer).toHaveBeenCalled();
		expect(() => h.run({ action: 'respond', handle, ke2: 'k', negotiated: null })).toThrow('pair_receiver');
		expect(() => h.run({ action: 'decrypt', handle, encrypted: 'e', iv: 'i', pqCt: null, negotiated: null })).toThrow('pair_receiver');
	});
	it('refuses without the binding export and zeroizes everything on dispose', () => {
		expect(() => createPairReceiverHost({}).run({ action: 'open', offerPq: true })).toThrow('unavailable');
		const { host: h, instance } = host();
		h.run({ action: 'open', offerPq: true });
		h.dispose();
		expect(instance.abort).toHaveBeenCalled();
		expect(instance.free).toHaveBeenCalled();
	});
});
