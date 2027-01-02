/**
 * Borrow of a core dispatcher's ADMITTED Rust client by a sibling unit of the
 * same shared Worker realm (the `drafts` unit).
 *
 * No second client and no second admission: the drafts unit runs its short Rust
 * draft calls on the client the history `core` lease already admitted for the
 * bound principal. A borrow is granted only while that dispatcher is idle (no
 * request, client phase, send, initial sync or admission in flight) and marks
 * the dispatcher busy until released, exactly like one of its own requests: a
 * request arriving meanwhile is held and delivered when the borrow is released.
 * The client is never freed under a borrow: `reading` defers its retirement and
 * `release()` completes a retirement that happened meanwhile.
 *
 * Registration is the single hook in workerRuntime.ts (`registerCoreClientBorrows`).
 */
import type { WorkerRuntimeState } from '../workerRuntimeState';
import { retireOriginalClient, runClientPhase } from '../workerRuntimeState';
import type { RustClient } from '../workerRuntimeTypes';
import { drainPendingSocketFrames, socketFeedOf } from '../workerSocketQueue';
import { traceWorker } from '../workerTrace';

/** Admitted session identity of a borrowed client (read while idle). */
export interface BorrowedCoreStatus { readonly handle: string; readonly generation: number; readonly principal: string }
export interface CoreClientBorrow {
	readonly client: RustClient;
	readonly status: BorrowedCoreStatus;
	/** Idempotent. The dispatcher accepts requests again afterwards. */
	release(): void;
}
/**
 * `none`: no admitted client for the principal (history not bound); `local`: only
 * a local-only (cache-read) client, which has no server authority; `busy`: an
 * admitted client exists but its dispatcher stayed busy.
 */
export type CoreBorrowRefusal = 'none' | 'local' | 'busy';

const sources = new Set<WorkerRuntimeState>();
/**
 * Page requests that reached a dispatcher while a borrow was active, in arrival
 * order. They are delivered to the dispatcher's own listener when the borrow is
 * released, so a history request that lands in the gap between two of its
 * requests waits a few milliseconds instead of being refused as busy.
 */
const deferred = new WeakMap<WorkerRuntimeState, Gate>();
/**
 * `holds`: borrowers waiting for this dispatcher while it runs short reads. A
 * page request arriving then is held like during a borrow, so the waiting
 * borrower takes the client once the in-flight read ends instead of polling
 * against a steady stream of reads (embed loads after a reply kept a draft
 * save, and the send waiting on it, out for seconds).
 */
interface Gate { lent: boolean; holds: number; events: Event[]; deliver: (event: Event) => void }

/** Called once per core dispatcher by installBrowserCoreWorker; returns the unregister hook. */
export function registerCoreClientBorrows(rt: WorkerRuntimeState): () => void {
	sources.add(rt);
	const deliver = rt.receiveListener;
	const gate: Gate = { lent: false, holds: 0, events: [], deliver };
	deferred.set(rt, gate);
	// The dispatcher re-adds `rt.receiveListener` itself (owned cache reads), so the
	// gate replaces that one listener rather than adding a second.
	const gated = (event: Event) => {
		if (gate.lent || gate.holds > 0 || gate.events.length > 0) { gate.events.push(event); traceWorker('defer', gate.lent ? 'lent' : gate.holds > 0 ? 'held' : 'queued'); }
		else deliver(event);
	};
	rt.endpoint.removeEventListener('message', deliver);
	rt.receiveListener = gated;
	rt.endpoint.addEventListener('message', gated);
	return () => {
		sources.delete(rt);
		deferred.delete(rt);
		gate.events.length = 0;
	};
}

/** Delivers requests held during a borrow, stopping if one of them lends the client again. */
function flushDeferred(rt: WorkerRuntimeState): void {
	const gate = deferred.get(rt);
	if (!gate || gate.lent || gate.holds > 0) return;
	if (gate.events.length > 0) traceWorker('flush');
	while (gate.events.length > 0 && !gate.lent && gate.holds === 0) gate.deliver(gate.events.shift() as Event);
}

/**
 * Owned cache reads drive Rust operations on the client without setting
 * `reading`; a draft operation entering between their awaits would unwind the
 * client's active-operation lease out of order, so any in-flight read is busy.
 * Returns the first dispatcher state that keeps the client from being lent
 * (diagnostic name only), or null when the dispatcher is idle.
 */
function busyReason(rt: WorkerRuntimeState): string | null {
	if (rt.initialSync !== null) return 'initial_sync';
	if (rt.firstSessionTask !== null) return 'first_session';
	if (rt.passwordAdmission !== null) return 'password_admission';
	if (rt.sending !== null) return 'sending';
	if (rt.ownedCacheReads.size > 0) return 'owned_cache_read';
	if (rt.cacheRead !== null) return 'cache_read';
	if (rt.localRead !== null) return 'local_read';
	if (rt.reading !== null) return 'reading';
	if (rt.busy) return 'request';
	return null;
}

function lend(rt: WorkerRuntimeState, client: RustClient): () => void {
	rt.busy = true;
	rt.reading = client;
	traceWorker('lend');
	const gate = deferred.get(rt);
	if (gate) gate.lent = true;
	let released = false;
	return () => {
		if (released) return;
		released = true;
		traceWorker('release');
		if (rt.reading === client) rt.reading = null;
		rt.busy = false;
		if (gate) gate.lent = false;
		retireOriginalClient(rt, client);
		flushDeferred(rt);
	};
}

/**
 * `allowLocal`: lend a local-read-only client too. Only for borrowers that run
 * Rust's local-only plans (the drafts unit: encrypted draft row + durable intent);
 * the core refuses publication and every server operation on such a client.
 */
export interface BorrowOptions {
	readonly allowLocal?: boolean;
	/**
	 * Apply the socket frames the dispatcher queued while it was busy before lending
	 * (see workerSocketQueue.ts). For borrowers whose next step depends on the latest
	 * applied frame, such as the voice turn committing on the chat's messages_v.
	 */
	readonly drainSocketFrames?: boolean;
	/**
	 * Client affinity: lend only this client while a dispatcher of the principal
	 * still holds it (waiting while it is busy), so per-chat state kept inside one
	 * core Client (Project file-job approvals and privacy layer) stays on it. When
	 * no dispatcher holds it any more (retired or disposed), any client is lent.
	 */
	readonly prefer?: object;
	/**
	 * `borrowCoreClient` only: prefer the client the page feeds with server chat frames.
	 * A page can hold a second admitted client that is never fed (the first session check
	 * leaves one for the main page to adopt); its chat versions stand still, so the server
	 * refuses what is built on them. When no client is fed, any client is lent.
	 */
	readonly socketFed?: boolean;
	/**
	 * When the dispatcher is busy only with an open send, lend its client as one
	 * more serialized client phase between the send's own phases. For server
	 * frames that must not wait for a whole streamed turn (live Project commits).
	 */
	readonly betweenSendPhases?: boolean;
}

function matches(rt: WorkerRuntimeState, principal: string): boolean {
	const expected = rt.configuration.expectedPrincipal;
	return !rt.disposed && !!rt.client && rt.configuration.admission === 'existing_key' && !!expected
		&& expected.toLowerCase() === principal.toLowerCase();
}

/** The principal's client that was fed with server chat frames last, if any. */
function socketFedClient(principal: string): RustClient | undefined {
	let fed: RustClient | undefined;
	for (const rt of sources) {
		if (!rt.client || !matches(rt, principal)) continue;
		if (socketFeedOf(rt.client) > (fed ? socketFeedOf(fed) : 0)) fed = rt.client;
	}
	return fed;
}

/** Applies queued frames on every idle dispatcher of the principal (each drain holds that dispatcher busy). */
async function drainIdleSources(principal: string): Promise<void> {
	for (const rt of [...sources]) {
		if (matches(rt, principal) && busyReason(rt) === null && rt.socketQueue.frames.length > 0) await drainPendingSocketFrames(rt);
	}
}

/** One attempt. Local-only (cache-read) admissions confer no server authority and are skipped unless `allowLocal`. */
export function tryBorrowCoreClient(principal: string, observeBusy?: (reason: string) => void, options: BorrowOptions = {}): CoreClientBorrow | CoreBorrowRefusal {
	let busy = false, local = false;
	const preferred = options.prefer === undefined ? undefined
		: [...sources].find((rt) => rt.client === options.prefer && matches(rt, principal));
	for (const rt of preferred ? [preferred] : sources) {
		const client = rt.client;
		if (!client || !matches(rt, principal)) continue;
		const reason = busyReason(rt);
		if (reason !== null) { busy = true; observeBusy?.(reason); continue; }
		if (options.drainSocketFrames === true && rt.socketQueue.frames.length > 0) { busy = true; observeBusy?.('socket_frames'); continue; }
		const release = lend(rt, client);
		const status = client.admitted_status();
		let snapshot: BorrowedCoreStatus | null = null, statusLocal = false;
		try {
			statusLocal = status.local_read_only === true;
			if ((options.allowLocal === true || status.local_read_only !== true) && status.principal.toLowerCase() === principal.toLowerCase()) {
				snapshot = Object.freeze({ handle: status.handle, generation: status.generation, principal: status.principal });
			}
		} finally { status.free(); }
		if (!snapshot) { local ||= statusLocal; release(); continue; }
		return Object.freeze({ client, status: snapshot, release });
	}
	return busy ? 'busy' : local ? 'local' : 'none';
}

const RETRY_MS = 20;
/** Busy states that end on their own within one read; a send or sync is never held up. */
const SHORT_BUSY = new Set(['owned_cache_read', 'cache_read', 'local_read', 'reading', 'request']);
/**
 * Longest a waiting borrower holds page requests. Enough for the in-flight read
 * to end; a dispatcher still busy after that (one long read) serves its page
 * requests again while the borrower keeps polling as before.
 */
const HOLD_MAX_MS = 400;

/**
 * Holds new page requests on the matching dispatchers that are busy only with
 * short reads, and stops holding ones that started a send, sync or admission
 * (those run long; their page requests are never held). `held` collects the holds.
 */
function holdShortReads(principal: string, held: Set<WorkerRuntimeState>, options: BorrowOptions): void {
	for (const rt of sources) {
		if (!matches(rt, principal) || (options.prefer !== undefined && rt.client !== options.prefer)) continue;
		const gate = deferred.get(rt);
		if (!gate) continue;
		const reason = busyReason(rt);
		const short = reason !== null && SHORT_BUSY.has(reason);
		if (short && !held.has(rt)) { held.add(rt); gate.holds += 1; traceWorker('hold', reason); }
		else if (!short && reason !== null && held.has(rt)) { held.delete(rt); gate.holds -= 1; flushDeferred(rt); }
	}
}

function releaseHolds(held: Set<WorkerRuntimeState>): void {
	for (const rt of held) {
		const gate = deferred.get(rt);
		if (gate) gate.holds -= 1;
		traceWorker('unhold');
		flushDeferred(rt);
	}
	held.clear();
}

/**
 * Send phases run one at a time through runClientPhase (which holds `reading` and
 * the auth-refresh lock), so a borrow taken as a phase never enters the send's Rust
 * operation between its awaits. Returns null when no such dispatcher can lend now.
 */
async function borrowBetweenSendPhases(principal: string, options: BorrowOptions): Promise<CoreClientBorrow | null> {
	const rt = [...sources].find((candidate) => matches(candidate, principal) && busyReason(candidate) === 'sending'
		&& (options.prefer === undefined || candidate.client === options.prefer));
	const client = rt?.client;
	if (!rt || !client) return null;
	let releasePhase!: () => void;
	const held = new Promise<void>((resolve) => { releasePhase = resolve; });
	const entered = await new Promise<boolean>((resolve) => {
		runClientPhase(rt, client, async () => { resolve(true); await held; }).catch(() => resolve(false));
	});
	if (!entered) return null;
	const status = client.admitted_status();
	let snapshot: BorrowedCoreStatus | null = null;
	try {
		if (status.local_read_only !== true && status.principal.toLowerCase() === principal.toLowerCase()) {
			snapshot = Object.freeze({ handle: status.handle, generation: status.generation, principal: status.principal });
		}
	} finally { status.free(); }
	if (!snapshot) { releasePhase(); return null; }
	return Object.freeze({ client, status: snapshot, release: () => releasePhase() });
}

/**
 * Waits (bounded) for an idle admitted client. Never borrows past `signal`.
 * `observeBusy` is told, per refused attempt, which dispatcher state was busy.
 */
export async function borrowCoreClient(principal: string, signal: AbortSignal, timeoutMs: number,
	observeBusy?: (reason: string) => void, requested: BorrowOptions = {}): Promise<CoreClientBorrow | CoreBorrowRefusal> {
	const deadline = Date.now() + timeoutMs;
	const held = new Set<WorkerRuntimeState>();
	const holdUntil = Date.now() + Math.min(HOLD_MAX_MS, timeoutMs);
	try {
		for (;;) {
			if (signal.aborted) throw new Error('cancelled');
			const options: BorrowOptions = requested.socketFed === true && requested.prefer === undefined
				? { ...requested, prefer: socketFedClient(principal) } : requested;
			// Drain first, then borrow with the same busy/admission checks; the borrow is
			// refused while frames are still queued, so a lent client has applied them all.
			if (options.drainSocketFrames === true) await drainIdleSources(principal);
			if (signal.aborted) throw new Error('cancelled');
			const outcome = tryBorrowCoreClient(principal, observeBusy, options);
			if (outcome === 'busy' && options.betweenSendPhases === true && options.drainSocketFrames !== true) {
				const phase = await borrowBetweenSendPhases(principal, options);
				if (phase) return phase;
			}
			if (outcome !== 'busy' || Date.now() >= deadline) return outcome;
			if (Date.now() < holdUntil) holdShortReads(principal, held, options);
			else releaseHolds(held);
			await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
		}
	} finally {
		// A lent client keeps its own gate closed until release; held requests then follow in order.
		releaseHolds(held);
	}
}
