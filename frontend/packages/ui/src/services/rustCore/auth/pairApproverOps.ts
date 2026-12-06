/**
 * Worker-side host of the web pairing approver (spec: specifications/features/auth
 * #auth.pair-login.lifecycle). Each exchange is a `WebPairApprover` of the shared
 * Rust core, kept in this Worker's WASM memory; the page holds only an integer
 * handle and receives wire values (PIN, KE2, ciphertext, iv, pq_ct, version).
 * No protocol or crypto logic lives here: calls are forwarded to Rust.
 */
export interface RustPairApprover {
	pin(): string;
	protocol_version(): number;
	receive_request(ke1: string): string;
	verify_finish(ke3: string): void;
	seal(bundleJson: string): string;
	abort(): void;
	free?(): void;
}
export interface RustPairApproverBinding {
	WebPairApprover: { open(fieldsJson: string, receiverPqPublicKey?: string): RustPairApprover };
}

export type PairApproverCall =
	| { action: 'open'; args: string; pqKey: string | null }
	| { action: 'request' | 'finish' | 'seal'; handle: number; args: string }
	| { action: 'abort'; handle: number };

/** Hard cap so a misbehaving page cannot pile up exchanges (each holds an OPAQUE record). */
const MAX_OPEN = 4;

export interface PairApproverHost {
	run(call: PairApproverCall): unknown;
	dispose(): void;
}

export function createPairApproverHost(binding: unknown): PairApproverHost {
	const open = new Map<number, RustPairApprover>();
	let next = 1;
	const approver = (handle: number): RustPairApprover => {
		const found = open.get(handle);
		if (!found) throw 'pair_approver';
		return found;
	};
	const close = (handle: number): void => {
		const found = open.get(handle);
		open.delete(handle);
		if (found) { found.abort(); found.free?.(); }
	};
	return {
		run(call) {
			const rust = (binding as Partial<RustPairApproverBinding> | null)?.WebPairApprover;
			if (!rust || typeof rust.open !== 'function') throw 'unavailable';
			switch (call.action) {
				case 'open': {
					if (open.size >= MAX_OPEN) throw 'pair_approver';
					const instance = rust.open(call.args, call.pqKey ?? undefined);
					const handle = next++;
					open.set(handle, instance);
					return { handle, pin: instance.pin(), protocolVersion: instance.protocol_version() };
				}
				case 'request': return guard(call.handle, () => approver(call.handle).receive_request(call.args));
				case 'finish': return guard(call.handle, () => { approver(call.handle).verify_finish(call.args); return true; });
				case 'seal': return guard(call.handle, () => { const sealed = JSON.parse(approver(call.handle).seal(call.args)); close(call.handle); return sealed; });
				case 'abort': close(call.handle); return true;
			}
		},
		dispose() { for (const handle of [...open.keys()]) close(handle); },
	};
	/** A failed step closes its exchange: Rust already zeroized it, so the handle is dead. */
	function guard<T>(handle: number, step: () => T): T {
		try { return step(); } catch (error) { close(handle); throw error; }
	}
}
