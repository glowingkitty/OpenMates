// contract-test-file: tooling
// Worker host of the web pairing approver: handles, step forwarding, fail-closed cleanup. Crypto is pinned by
// packages/openmates-rust/src/pairing/approver_session_tests.rs against the real receiver.
import { describe, expect, it, vi } from 'vitest';
import { createPairApproverHost, type RustPairApprover } from '../pairApproverOps';

function approver(overrides: Partial<RustPairApprover> = {}): RustPairApprover & { abort: ReturnType<typeof vi.fn>; free: ReturnType<typeof vi.fn> } {
	return {
		pin: () => 'ABC346', protocol_version: () => 3,
		receive_request: vi.fn(() => 'ke2'), verify_finish: vi.fn(),
		seal: vi.fn(() => JSON.stringify({ protocol_version: 3, encrypted_bundle: 'b', iv: 'i', pq_ct: 'c', grant_hash: 'h' })),
		abort: vi.fn(), free: vi.fn(), ...overrides,
	} as never;
}
function host(instance = approver()) {
	const open = vi.fn(() => instance);
	return { instance, open, host: createPairApproverHost({ WebPairApprover: { open } }) };
}

describe('pair approver Worker host', () => {
	it('opens with the relay key and returns only the PIN, version and an opaque handle', () => {
		const { host: h, open } = host();
		const result = h.run({ action: 'open', args: '{"token":"T"}', pqKey: 'pq' }) as { handle: number; pin: string; protocolVersion: number };
		expect(open).toHaveBeenCalledWith('{"token":"T"}', 'pq');
		expect(result).toEqual({ handle: expect.any(Number), pin: 'ABC346', protocolVersion: 3 });
	});
	it('opens v2 without a key', () => {
		const { host: h, open } = host();
		h.run({ action: 'open', args: '{}', pqKey: null });
		expect(open).toHaveBeenCalledWith('{}', undefined);
	});
	it('forwards the steps and frees the exchange after seal', () => {
		const { host: h, instance } = host();
		const { handle } = h.run({ action: 'open', args: '{}', pqKey: null }) as { handle: number };
		expect(h.run({ action: 'request', handle, args: 'ke1' })).toBe('ke2');
		expect(h.run({ action: 'finish', handle, args: 'ke3' })).toBe(true);
		expect(h.run({ action: 'seal', handle, args: '{}' })).toMatchObject({ pq_ct: 'c', grant_hash: 'h' });
		expect(instance.free).toHaveBeenCalled();
		expect(() => h.run({ action: 'request', handle, args: 'x' })).toThrow('pair_approver');
	});
	it('closes the exchange when a step fails', () => {
		const instance = approver({ verify_finish: vi.fn(() => { throw 'pair_approver'; }) });
		const { host: h } = host(instance);
		const { handle } = h.run({ action: 'open', args: '{}', pqKey: null }) as { handle: number };
		expect(() => h.run({ action: 'finish', handle, args: 'bad' })).toThrow('pair_approver');
		expect(instance.abort).toHaveBeenCalled();
		expect(() => h.run({ action: 'seal', handle, args: '{}' })).toThrow('pair_approver');
	});
	it('refuses without the binding export and zeroizes everything on dispose', () => {
		expect(() => createPairApproverHost({}).run({ action: 'open', args: '{}', pqKey: null })).toThrow('unavailable');
		const { host: h, instance } = host();
		h.run({ action: 'open', args: '{}', pqKey: null });
		h.dispose();
		expect(instance.abort).toHaveBeenCalled();
	});
});
