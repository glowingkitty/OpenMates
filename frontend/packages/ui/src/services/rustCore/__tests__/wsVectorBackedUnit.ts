// Reference binding for the shared Rust `ws` unit in plain Vitest.
// The real unit needs the wasm Worker, which only the rust-wasm browser CI mode
// has. This installs the real router, installer and page client over a binding
// that answers the committed outcomes (packages/openmates-rust/src/web_ws/ts_vectors.json);
// the Rust decisions themselves are proven by web_ws/tests.rs, which replays the same file.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createSharedCoreClient, registerSharedRustCore, type SharedWorkerEndpoint } from '../host/sharedCoreRegistry';
import { createSharedWorkerRouter } from '../host/sharedWorkerProtocol';
import { installWsUnit } from '../ws/wsUnit';
import type { WsBinding } from '../ws/wsProtocol';

export const wsVectors = JSON.parse(readFileSync(resolve(__dirname, '../../../../../../../packages/openmates-rust/src/web_ws/ts_vectors.json'), 'utf8'));

const canon = (value: unknown): string => JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v)
	? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

function lookup(section: string, input: unknown): Record<string, unknown> | undefined {
	const wanted = canon(input);
	return wsVectors[section].find((c: { in: unknown }) => canon(c.in) === wanted)?.out;
}

function answer(section: string, input: string): string {
	const found = lookup(section, JSON.parse(input));
	if (!found) throw new Error('protocol');
	return JSON.stringify(found);
}

/** Close plan: the close vectors, plus Rust's rule that a clean close or any code other than 1008/abnormal 1006 resets the counter and takes the reconnect-backoff decision. */
function closePlan(input: string): string {
	const parsed = JSON.parse(input) as { code: number; wasClean: boolean; authenticated: boolean; reconnectAttempts: number };
	const exact = lookup('close', parsed);
	if (exact) return JSON.stringify(exact);
	if (parsed.code === 1008 || (parsed.code === 1006 && !parsed.wasClean)) throw new Error('protocol');
	const backoff = lookup('reconnect', { authenticated: parsed.authenticated, reconnectAttempts: parsed.reconnectAttempts });
	if (!backoff) throw new Error('protocol');
	return JSON.stringify({ ...backoff, consecutive: 0 });
}

export const wsVectorBinding: WsBinding = {
	ws_close_plan: closePlan,
	ws_session_result: (input) => answer('session', input),
	ws_reconnect_plan: (input) => answer('reconnect', input),
	ws_pong_timeout: (input) => answer('pong', input),
	ws_lifecycle: (input) => answer('lifecycle', input),
	ws_periodic_retry: (input) => answer('periodic', input),
	ws_incognito_refusal: (input) => answer('incognitoRefusal', input),
};

function fakeWorker(): SharedWorkerEndpoint {
	const listeners: Record<string, ((event: Event) => void)[]> = { message: [], error: [], messageerror: [] };
	const router = createSharedWorkerRouter({
		installers: { ws: installWsUnit },
		loadBinding: async () => wsVectorBinding,
		reply: (reply) => queueMicrotask(() => { for (const l of listeners.message) l({ data: reply } as MessageEvent); }),
	});
	return {
		postMessage(message, transfer) { void router.handle(message, transfer as MessagePort[]); },
		addEventListener(type, listener) { listeners[type].push(listener); },
		terminate() {},
	};
}

/** Registers the vector-backed `ws` unit as the shared core; returns the unregister function. */
export function registerVectorBackedWsUnit(): () => void {
	return registerSharedRustCore(createSharedCoreClient(fakeWorker));
}
