/**
 * Rolling timing trace of the shared Rust core Worker for the open-speed breakdown
 * (real-inference-chat-open-speed.spec.ts reads it through Playwright's Worker handle).
 *
 * Entries carry a fixed event kind, a fixed-shape name (operation or busy reason) and
 * absolute epoch milliseconds, never ids or content. The newest MAX_ENTRIES are kept, so
 * late events (a chat opened long after login) are visible and the buffer stays bounded.
 */
const NAME = /^[a-z][a-z0-9_:-]{0,63}$/;
const MAX_ENTRIES = 512;

export interface WorkerTraceEntry { readonly at: number; readonly ev: string; readonly name: string }

const entries: WorkerTraceEntry[] = [];
let published = false;

/** Records one event; names outside the fixed shape are recorded as `other`. */
export function traceWorker(ev: 'op-in' | 'op-out' | 'hold' | 'unhold' | 'defer' | 'flush' | 'lend' | 'release' | 'borrow', name = ''): void {
	if (typeof performance === 'undefined') return;
	entries.push({ at: Math.round((performance.timeOrigin + performance.now()) * 10) / 10, ev, name: name === '' || NAME.test(name) ? name : 'other' });
	if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
	if (!published) {
		published = true;
		// Read-only JSON snapshot for the bench; no callback or mutable array is exposed.
		Object.defineProperty(globalThis, '__openmatesWorkerTrace', { get: () => JSON.stringify(entries), configurable: true });
	}
}
