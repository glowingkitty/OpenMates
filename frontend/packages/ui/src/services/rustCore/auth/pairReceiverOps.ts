/**
 * Worker-side host of the web pairing receiver (spec: specifications/features/auth
 * #auth.pair-login.lifecycle). Each exchange is a `WebPairReceiver` of the shared
 * Rust core, kept in this Worker's WASM memory (OPAQUE client state, X-Wing seed).
 * The page holds an integer handle and receives wire values, the receiver
 * capability and the decrypted account bundle. No protocol or crypto logic lives
 * here: calls are forwarded to Rust.
 */
export interface RustPairReceiver {
	secret(): string;
	hash(): string;
	pq_public_key(): string | undefined;
	decline_offer(): void;
	start(fieldsJson: string, pin: string): string;
	respond(ke2: string, negotiated?: number): string;
	decrypt(encrypted: string, iv: string, pqCt: string | undefined, negotiated?: number): string;
	abort(): void;
	free?(): void;
}
export interface RustPairReceiverBinding {
	WebPairReceiver: { open(offerPq: boolean): RustPairReceiver };
}

export type PairReceiverCall =
	| { action: 'open'; offerPq: boolean }
	| { action: 'decline'; handle: number }
	| { action: 'start'; handle: number; fields: string; pin: string }
	| { action: 'respond'; handle: number; ke2: string; negotiated: number | null }
	| { action: 'decrypt'; handle: number; encrypted: string; iv: string; pqCt: string | null; negotiated: number | null }
	| { action: 'abort'; handle: number };

/** Hard cap so a misbehaving page cannot pile up exchanges (each holds an OPAQUE state). */
const MAX_OPEN = 4;

export interface PairReceiverHost {
	run(call: PairReceiverCall): unknown;
	dispose(): void;
}

const validVersion = (value: number | null): number | undefined => {
	if (value === null || value === 2 || value === 3) return value ?? undefined;
	throw 'pair_receiver';
};

export function createPairReceiverHost(binding: unknown): PairReceiverHost {
	const open = new Map<number, RustPairReceiver>();
	let next = 1;
	const receiver = (handle: number): RustPairReceiver => {
		const found = open.get(handle);
		if (!found) throw 'pair_receiver';
		return found;
	};
	const close = (handle: number): void => {
		const found = open.get(handle);
		open.delete(handle);
		if (found) { found.abort(); found.free?.(); }
	};
	/** A failed step closes its exchange: Rust already zeroized it, so the handle is dead. */
	function guard<T>(handle: number, step: () => T): T {
		try { return step(); } catch (error) { close(handle); throw error; }
	}
	return {
		run(call) {
			const rust = (binding as Partial<RustPairReceiverBinding> | null)?.WebPairReceiver;
			if (!rust || typeof rust.open !== 'function') throw 'unavailable';
			switch (call.action) {
				case 'open': {
					if (open.size >= MAX_OPEN) throw 'pair_receiver';
					const instance = rust.open(call.offerPq);
					const handle = next++;
					open.set(handle, instance);
					return { handle, secret: instance.secret(), hash: instance.hash(), pqPublicKey: instance.pq_public_key() ?? null };
				}
				case 'decline': receiver(call.handle).decline_offer(); return true;
				case 'start': return guard(call.handle, () => receiver(call.handle).start(call.fields, call.pin));
				case 'respond': return guard(call.handle, () => receiver(call.handle).respond(call.ke2, validVersion(call.negotiated)));
				case 'decrypt': return guard(call.handle, () => {
					const bundle = JSON.parse(receiver(call.handle).decrypt(call.encrypted, call.iv, call.pqCt ?? undefined, validVersion(call.negotiated)));
					close(call.handle);
					return bundle;
				});
				case 'abort': close(call.handle); return true;
			}
		},
		dispose() { for (const handle of [...open.keys()]) close(handle); },
	};
}
