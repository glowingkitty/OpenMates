// Shared-core `drafts` unit: admitted-client borrow (idle only, no second
// client), Worker unit routing/failure codes around the Rust draft calls, and
// the page route (explicit TS routing, saved + synced, send failure keeps the
// durable intent and frees the handle).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { borrowCoreClient, registerCoreClientBorrows, tryBorrowCoreClient } from '../drafts/coreClientBorrow';
import { markSocketFed } from '../workerSocketQueue';
import { installDraftsUnit, type DraftsUnitDeps } from '../drafts/draftsUnit';
import { resetRustDraftRouteForTests, saveDraftWithRustCore } from '../drafts/rustDraftRoute';
import { createSharedCoreClient, registerSharedRustCore, type SharedWorkerEndpoint } from '../host/sharedCoreRegistry';
import { createSharedWorkerRouter, type UnitInstallContext, type UnitInstallers } from '../host/sharedWorkerProtocol';
import { createUnitPort } from '../host/unitPort';
import type { DraftsProtocol } from '../drafts/draftsProtocol';
import { runClientPhase, type WorkerRuntimeState } from '../workerRuntimeState';
import type { CoreClientBorrow } from '../drafts/coreClientBorrow';
import { draftProjection } from '../browserDraftProtocol';

// Borrow-side drain ordering only: the real drain applies frames on the Rust client.
const socketDrain = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../workerSocketQueue', async (importOriginal) => ({
	...(await importOriginal<typeof import('../workerSocketQueue')>()),
	drainPendingSocketFrames: vi.fn(async (rt: { socketQueue: { frames: unknown[] }; reading: unknown; client: unknown }) => {
		socketDrain.calls.push(`drain:${rt.socketQueue.frames.length}:busy=${rt.reading !== null}`);
		rt.reading = rt.client;
		await Promise.resolve();
		rt.socketQueue.frames = [];
		rt.reading = null;
	})
}));

const PRINCIPAL = '11111111-2222-3333-4444-555555555555';
const CHAT = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const RESOURCE = '99999999-8888-7777-6666-555555555555';
const SCOPE = { lifecycleGeneration: 1, workspaceEpoch: 0 };

function fakeClient(status: { local_read_only?: boolean; principal?: string } = {}) {
	return {
		freed: false,
		admitted_status: () => ({ handle: 'h', generation: 1, principal: status.principal ?? PRINCIPAL, local_read_only: status.local_read_only ?? false, free() {} }),
		invalidate() {},
		free() { this.freed = true; }
	};
}

function fakeRuntime(client: ReturnType<typeof fakeClient> | null, overrides: Record<string, unknown> = {}) {
	return {
		disposed: false, client, busy: false, reading: null, sending: null, initialSync: null, firstSessionTask: null,
		passwordAdmission: null, cacheRead: null, localRead: null, ownedCacheReads: new Map(), retainedClients: new Map(), freedClients: new Set(),
		endpoint: new EventTarget(), receiveListener: () => {},
		configuration: { admission: 'existing_key', expectedPrincipal: PRINCIPAL }, ...overrides
	} as unknown as WorkerRuntimeState;
}

describe('core client borrow', () => {
	const cleanups: (() => void)[] = [];
	afterEach(() => { for (const c of cleanups.splice(0)) c(); });

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('lends the admitted client only while the dispatcher is idle and restores it on release', () => {
		const client = fakeClient();
		const rt = fakeRuntime(client);
		cleanups.push(registerCoreClientBorrows(rt));
		const borrow = tryBorrowCoreClient(PRINCIPAL.toUpperCase()) as CoreClientBorrow;
		expect(borrow.client).toBe(client);
		expect(borrow.status).toEqual({ handle: 'h', generation: 1, principal: PRINCIPAL });
		expect(rt.busy).toBe(true);
		expect(tryBorrowCoreClient(PRINCIPAL)).toBe('busy');
		borrow.release();
		borrow.release();
		(rt.ownedCacheReads as Map<number, unknown>).set(1, {});
		expect(tryBorrowCoreClient(PRINCIPAL), 'an in-flight owned cache read keeps the client busy').toBe('busy');
		rt.ownedCacheReads.clear();
		expect(rt.busy).toBe(false);
		expect(rt.reading).toBeNull();
		expect(client.freed).toBe(false);
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('holds a dispatcher request that arrives during a borrow and delivers it in order on release', () => {
		const delivered: string[] = [];
		const rt = fakeRuntime(fakeClient(), { receiveListener: (event: Event) => { delivered.push((event as MessageEvent).data as string); } });
		cleanups.push(registerCoreClientBorrows(rt));
		const send = (data: string) => rt.endpoint.dispatchEvent(new MessageEvent('message', { data }));
		send('before');
		const borrow = tryBorrowCoreClient(PRINCIPAL) as CoreClientBorrow;
		send('during-1');
		send('during-2');
		expect(delivered, 'requests wait while the client is lent').toEqual(['before']);
		borrow.release();
		expect(delivered).toEqual(['before', 'during-1', 'during-2']);
		send('after');
		expect(delivered).toEqual(['before', 'during-1', 'during-2', 'after']);
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('lends a local-only client only when the borrower allows local plans', () => {
		const rt = fakeRuntime(fakeClient({ local_read_only: true }));
		cleanups.push(registerCoreClientBorrows(rt));
		const borrow = tryBorrowCoreClient(PRINCIPAL, undefined, { allowLocal: true }) as CoreClientBorrow;
		expect(borrow.status.principal).toBe(PRINCIPAL);
		expect(rt.busy).toBe(true);
		borrow.release();
		expect(tryBorrowCoreClient(PRINCIPAL)).toBe('local');
		expect(tryBorrowCoreClient(PRINCIPAL, undefined, { allowLocal: true })).toMatchObject({ status: { principal: PRINCIPAL } });
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary
	it('lends only the preferred client while a dispatcher still holds it, and any client once it is gone', () => {
		const first = fakeClient();
		const second = fakeClient();
		const a = fakeRuntime(first);
		const b = fakeRuntime(second);
		cleanups.push(registerCoreClientBorrows(a), registerCoreClientBorrows(b));
		const preferred = tryBorrowCoreClient(PRINCIPAL, undefined, { prefer: second }) as CoreClientBorrow;
		expect(preferred.client, 'the preferred client is lent although another one is idle').toBe(second);
		expect(tryBorrowCoreClient(PRINCIPAL, undefined, { prefer: second }), 'a busy preferred client is waited for').toBe('busy');
		preferred.release();
		const unregisterB = cleanups.pop() as () => void;
		unregisterB();
		const fallback = tryBorrowCoreClient(PRINCIPAL, undefined, { prefer: second }) as CoreClientBorrow;
		expect(fallback.client, 'a retired preferred client no longer pins the borrow').toBe(first);
		fallback.release();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary
	it('lends the client that is fed with server chat frames, waits for it while busy, and any client when none is fed', async () => {
		const idle = fakeClient();
		const fed = fakeClient();
		cleanups.push(registerCoreClientBorrows(fakeRuntime(idle)), registerCoreClientBorrows(fakeRuntime(fed)));
		const lend = (timeoutMs = 1000) => borrowCoreClient(PRINCIPAL, new AbortController().signal, timeoutMs, undefined, { socketFed: true });
		const unfed = await lend() as CoreClientBorrow;
		expect(unfed.client, 'nothing is fed yet: the first idle client is lent').toBe(idle);
		unfed.release();
		markSocketFed(fed as never);
		const lent = await lend() as CoreClientBorrow;
		expect(lent.client, 'the older idle client no longer answers for the fed one').toBe(fed);
		expect(await lend(60), 'a busy fed client is waited for, never replaced by the stale one').toBe('busy');
		lent.release();
		markSocketFed(idle as never);
		const latest = await lend() as CoreClientBorrow;
		expect(latest.client, 'the client fed last wins').toBe(idle);
		latest.release();
		(cleanups.shift() as () => void)();
		const left = await lend() as CoreClientBorrow;
		expect(left.client, 'a retired fed client no longer counts').toBe(fed);
		left.release();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('refuses other principals, local-only admissions and unregistered dispatchers', () => {
		const local = fakeRuntime(fakeClient({ local_read_only: true }));
		const other = fakeRuntime(fakeClient(), { configuration: { admission: 'existing_key', expectedPrincipal: CHAT } });
		const keyless = fakeRuntime(fakeClient(), { configuration: { admission: 'password' } });
		cleanups.push(registerCoreClientBorrows(other), registerCoreClientBorrows(keyless));
		expect(tryBorrowCoreClient(PRINCIPAL)).toBe('none');
		const unregisterLocal = registerCoreClientBorrows(local);
		expect(tryBorrowCoreClient(PRINCIPAL), 'a local-only history client is named, never lent').toBe('local');
		expect(local.busy).toBe(false);
		unregisterLocal();
		const rt = fakeRuntime(fakeClient());
		registerCoreClientBorrows(rt)();
		expect(tryBorrowCoreClient(PRINCIPAL)).toBe('none');
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('frees a client retired during the borrow only on release', () => {
		const client = fakeClient();
		const rt = fakeRuntime(client);
		cleanups.push(registerCoreClientBorrows(rt));
		const borrow = tryBorrowCoreClient(PRINCIPAL) as CoreClientBorrow;
		(rt as unknown as { client: unknown }).client = null;
		expect(client.freed).toBe(false);
		borrow.release();
		expect(client.freed).toBe(true);
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary
	it('applies queued socket frames before lending when the borrower asks for it', async () => {
		socketDrain.calls.length = 0;
		const frame = { handle: 'h', generation: 1, frame: { type: 'chat_turn_preflight_ack' }, bytes: 10 };
		const rt = fakeRuntime(fakeClient(), { socketQueue: { frames: [frame, frame], bytes: 20, drainedChats: new Map(), drainedIgnored: 0 } });
		cleanups.push(registerCoreClientBorrows(rt));
		expect(tryBorrowCoreClient(PRINCIPAL, undefined, { drainSocketFrames: true }), 'never lent while frames are queued').toBe('busy');
		expect(rt.busy).toBe(false);
		const borrow = await borrowCoreClient(PRINCIPAL, new AbortController().signal, 1000, undefined, { drainSocketFrames: true }) as CoreClientBorrow;
		expect(socketDrain.calls).toEqual(['drain:2:busy=false']);
		expect(rt.socketQueue.frames).toHaveLength(0);
		expect(borrow.client).toBe(rt.client);
		borrow.release();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary
	it('lends without draining by default (drafts) and leaves queued frames for the next op', async () => {
		socketDrain.calls.length = 0;
		const frame = { handle: 'h', generation: 1, frame: { type: 'chat_title_updated' }, bytes: 10 };
		const rt = fakeRuntime(fakeClient(), { socketQueue: { frames: [frame], bytes: 10, drainedChats: new Map(), drainedIgnored: 0 } });
		cleanups.push(registerCoreClientBorrows(rt));
		const borrow = await borrowCoreClient(PRINCIPAL, new AbortController().signal, 1000) as CoreClientBorrow;
		expect(socketDrain.calls).toEqual([]);
		expect(rt.socketQueue.frames).toHaveLength(1);
		borrow.release();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('waits a bounded time for a busy dispatcher', async () => {
		const rt = fakeRuntime(fakeClient(), { busy: true });
		cleanups.push(registerCoreClientBorrows(rt));
		const reasons: string[] = [];
		await expect(borrowCoreClient(PRINCIPAL, new AbortController().signal, 30, (reason) => reasons.push(reason))).resolves.toBe('busy');
		expect(reasons.length).toBeGreaterThan(0);
		expect(new Set(reasons), 'each refused attempt names the busy dispatcher state').toEqual(new Set(['request']));
		setTimeout(() => { (rt as unknown as { busy: boolean }).busy = false; }, 10);
		const borrow = await borrowCoreClient(PRINCIPAL, new AbortController().signal, 500);
		expect(typeof borrow).toBe('object');
		(borrow as CoreClientBorrow).release();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted
	it('a waiting borrower holds new page reads, takes the client when the in-flight read ends, then delivers them in order', async () => {
		const client = fakeClient();
		const delivered: string[] = [];
		const rt = fakeRuntime(client, { reading: client, receiveListener: (event: Event) => {
			const data = (event as MessageEvent).data as string;
			delivered.push(data);
			// Each delivered read starts at once, as the dispatcher does with queued embed loads.
			(rt as unknown as { reading: unknown }).reading = client;
		} });
		cleanups.push(registerCoreClientBorrows(rt));
		const send = (data: string) => rt.endpoint.dispatchEvent(new MessageEvent('message', { data }));
		const pending = borrowCoreClient(PRINCIPAL, new AbortController().signal, 1000);
		await new Promise((resolve) => setTimeout(resolve, 30));
		send('read-1');
		send('read-2');
		expect(delivered, 'reads arriving while a borrower waits are held').toEqual([]);
		(rt as unknown as { reading: unknown }).reading = null;
		const borrow = await pending as CoreClientBorrow;
		expect(borrow.client, 'the borrower gets the client before the held reads').toBe(client);
		expect(delivered).toEqual([]);
		borrow.release();
		expect(delivered, 'held reads follow in arrival order').toEqual(['read-1', 'read-2']);
		(rt as unknown as { reading: unknown }).reading = null;
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary
	it('never holds page requests of a sending dispatcher and stops holding after a short window', async () => {
		const delivered: string[] = [];
		const sendingRt = fakeRuntime(fakeClient(), { sending: {}, receiveListener: (event: Event) => { delivered.push((event as MessageEvent).data as string); } });
		cleanups.push(registerCoreClientBorrows(sendingRt));
		const sendTo = (rt: WorkerRuntimeState, data: string) => rt.endpoint.dispatchEvent(new MessageEvent('message', { data }));
		const pending = borrowCoreClient(PRINCIPAL, new AbortController().signal, 60);
		await new Promise((resolve) => setTimeout(resolve, 30));
		sendTo(sendingRt, 'during-send');
		expect(delivered, 'a send runs long: its page requests are served').toEqual(['during-send']);
		await expect(pending).resolves.toBe('busy');
		cleanups.pop()?.();

		const client = fakeClient();
		const readingRt = fakeRuntime(client, { reading: client, receiveListener: (event: Event) => { delivered.push((event as MessageEvent).data as string); } });
		cleanups.push(registerCoreClientBorrows(readingRt));
		const long = borrowCoreClient(PRINCIPAL, new AbortController().signal, 1000);
		await new Promise((resolve) => setTimeout(resolve, 30));
		sendTo(readingRt, 'held');
		expect(delivered).toEqual(['during-send']);
		await new Promise((resolve) => setTimeout(resolve, 450));
		expect(delivered, 'one long read: the hold ends and page requests flow again').toEqual(['during-send', 'held']);
		(readingRt as unknown as { reading: unknown }).reading = null;
		((await long) as CoreClientBorrow).release();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary
	it('lends a sending dispatcher only as one serialized client phase between the send phases', async () => {
		const client = fakeClient();
		const rt = fakeRuntime(client, {
			sending: {}, clientPhaseTail: Promise.resolve(), lifetime: { signal: new AbortController().signal },
			locks: { request: async (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
		});
		cleanups.push(registerCoreClientBorrows(rt));
		const signal = new AbortController().signal;
		await expect(borrowCoreClient(PRINCIPAL, signal, 30)).resolves.toBe('busy');
		const borrow = await borrowCoreClient(PRINCIPAL, signal, 30, undefined, { betweenSendPhases: true });
		expect(typeof borrow).toBe('object');
		expect((rt as unknown as { reading: unknown }).reading).toBe(client);
		const order: string[] = [];
		const sendPhase = runClientPhase(rt, client as never, async () => { order.push('send_phase'); });
		await Promise.resolve();
		order.push('frame');
		(borrow as CoreClientBorrow).release();
		await sendPhase;
		expect(order, 'the next send phase waits until the frame borrow is released').toEqual(['frame', 'send_phase']);
		expect((rt as unknown as { reading: unknown }).reading).toBeNull();
	});
});

interface FakeWrite { freed: boolean; acked: boolean }
function draftsHarness(options: { prepare?: (effect: (plan: string) => Promise<string>) => Promise<void>; refuse?: string; borrow?: 'none' | 'local' | 'busy'; seen?: { team: string | undefined; create: boolean }[]; ackFails?: boolean; readbackFailures?: number; offline?: boolean } = {}) {
	let readbackFailures = options.readbackFailures ?? 0;
	const writes: FakeWrite[] = [];
	const plans: string[] = [];
	let released = 0;
	const client = {
		async prepare_local_draft_with_options(_h: string, _g: number, owner: string, chatId: string, markdown: string, preview: string, _scope: string, _now: number, team: string | undefined, create: boolean, effect: (plan: string) => Promise<string>) {
			options.seen?.push({ team, create });
			expect(owner).toBe(PRINCIPAL);
			expect(markdown).toBe('Hello body');
			expect(preview).toBe('Hello preview');
			if (options.prepare) await options.prepare(effect);
			if (options.refuse) throw options.refuse;
			const state: FakeWrite = { freed: false, acked: false };
			writes.push(state);
			return {
				local_result: () => JSON.stringify({ version: 7 }),
				remote_payload: () => options.offline ? undefined : JSON.stringify({ chat_id: chatId, encrypted_draft_md: 'ct-md', encrypted_draft_preview: 'ct-preview', draft_v: 7 }),
				async acknowledge_transport() { if (options.ackFails) throw 'unavailable'; state.acked = true; return { take: () => JSON.stringify({ version: 7, remoteSynced: true }), free() {} }; },
				free() { state.freed = true; }
			};
		}
	};
	const deps: DraftsUnitDeps = {
		async borrow() {
			if (options.borrow) return options.borrow;
			return { client: client as never, status: { handle: 'h', generation: 1, principal: PRINCIPAL }, release() { released++; } };
		},
		effects: () => ({
			current() {},
			async execute(plan: string) {
				const kind = JSON.parse(plan).kind as string;
				plans.push(kind);
				if (kind === 'readback_draft' && readbackFailures > 0) { readbackFailures -= 1; throw new Error('draft_conflict'); }
				return '{}';
			},
			async close() {}
		}),
		resourceId: () => RESOURCE
	};
	return { writes, plans, deps, released: () => released };
}

const plan = (kind: string) => JSON.stringify({ version: 1, kind, operationId: RESOURCE, owner: PRINCIPAL, chatId: CHAT, scope: SCOPE, expected: null, queueMaximum: null, patch: null, change: null });

vi.mock('../browserDraftProtocol', async (original) => {
	const actual = await original<typeof import('../browserDraftProtocol')>();
	return { ...actual, parseBrowserDraftPlan: (encoded: string) => JSON.parse(encoded) };
});

function installUnit(deps: DraftsUnitDeps) {
	const channel = new MessageChannel();
	const controller = new AbortController();
	const context: UnitInstallContext = { binding: {}, ports: [channel.port2], generation: 1, principal: PRINCIPAL, signal: controller.signal } as UnitInstallContext;
	const dispose = installDraftsUnit(context, deps);
	return { port: createUnitPort<DraftsProtocol>(channel.port1), dispose, controller };
}

const saveRequest = () => ({ chatId: CHAT, markdown: new TextEncoder().encode('Hello body'), preview: 'Hello preview', scope: SCOPE, nowSeconds: 10, teamId: null, createChat: false });

describe('drafts unit', () => {
	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('saves through Rust, returns only version and ciphertext payload, then acknowledges', async () => {
		const h = draftsHarness();
		const { port, dispose } = installUnit(h.deps);
		const saved = await port.request('save', saveRequest());
		expect(saved).toEqual({ resourceId: RESOURCE, version: 7, payload: { chat_id: CHAT, encrypted_draft_md: 'ct-md', encrypted_draft_preview: 'ct-preview', draft_v: 7 },
			timing: { borrowWaitMs: expect.any(Number), borrowBusy: {}, prepareMs: expect.any(Number), effectMs: {} } });
		expect(JSON.stringify(saved)).not.toContain('Hello');
		expect(h.released()).toBe(1);
		await expect(port.request('acknowledge', { resourceId: RESOURCE })).resolves.toEqual({ version: 7, remoteSynced: true });
		expect(h.writes[0].acked).toBe(true);
		expect(h.released()).toBe(2);
		await expect(port.request('acknowledge', { resourceId: RESOURCE })).rejects.toMatchObject({ code: 'draft_resource_unknown' });
		dispose();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('offline save writes locally, returns no payload and keeps no acknowledgeable resource', async () => {
		const h = draftsHarness({ offline: true });
		const { port, dispose } = installUnit(h.deps);
		const saved = await port.request('save', saveRequest());
		expect(saved).toMatchObject({ version: 7, payload: null });
		expect(h.writes[0].freed).toBe(true);
		await expect(port.request('acknowledge', { resourceId: RESOURCE })).rejects.toMatchObject({ code: 'draft_resource_unknown' });
		dispose();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('passes the explicit team and create-chat inputs to Rust and validates them', async () => {
		const seen: { team: string | undefined; create: boolean }[] = [];
		const { port, dispose } = installUnit(draftsHarness({ seen }).deps);
		const TEAM = '33333333-3333-4333-8333-333333333333';
		await port.request('save', { ...saveRequest(), teamId: TEAM, createChat: true });
		await port.request('save', saveRequest());
		expect(seen).toEqual([{ team: TEAM, create: true }, { team: undefined, create: false }]);
		await expect(port.request('save', { ...saveRequest(), teamId: '' })).rejects.toMatchObject({ code: 'invalid_request' });
		await expect(port.request('save', { ...saveRequest(), createChat: 'yes' } as never)).rejects.toMatchObject({ code: 'invalid_request' });
		const { teamId: _teamId, ...withoutTeam } = saveRequest();
		await expect(port.request('save', withoutTeam as never)).rejects.toMatchObject({ code: 'invalid_request' });
		dispose();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('routes shape refusals decided before any write and fails refusals after a write', async () => {
		const shape = installUnit(draftsHarness({ refuse: 'browser_draft_existing_personal_required' }).deps);
		await expect(shape.port.request('save', saveRequest())).rejects.toMatchObject({ code: 'browser_draft_existing_personal_required' });
		const written = installUnit(draftsHarness({ refuse: 'browser_draft_forbidden', prepare: async (effect) => { await effect(plan('store_draft')); } }).deps);
		await expect(written.port.request('save', saveRequest())).rejects.toMatchObject({ code: 'draft_prepare_browser_draft_forbidden_after_store_draft' });
		const missing = installUnit(draftsHarness({ refuse: 'existing_chat_required' }).deps);
		await expect(missing.port.request('save', saveRequest())).rejects.toMatchObject({ code: 'existing_chat_required' });
		const internal = installUnit(draftsHarness({ refuse: 'unavailable' }).deps);
		await expect(internal.port.request('save', saveRequest())).rejects.toMatchObject({ code: 'draft_prepare_unavailable_after_none' });
		for (const unit of [shape, written, missing, internal]) unit.dispose();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('refuses not_admitted / core_busy without a client and rejects malformed requests', async () => {
		const none = installUnit(draftsHarness({ borrow: 'none' }).deps);
		await expect(none.port.request('save', saveRequest())).rejects.toMatchObject({ code: 'not_admitted' });
		const local = installUnit(draftsHarness({ borrow: 'local' }).deps);
		await expect(local.port.request('save', saveRequest())).rejects.toMatchObject({ code: 'local_session' });
		local.dispose();
		const busy = installUnit(draftsHarness({ borrow: 'busy' }).deps);
		await expect(busy.port.request('save', saveRequest())).rejects.toMatchObject({ code: 'core_busy' });
		await expect(busy.port.request('save', { ...saveRequest(), preview: '  ' })).rejects.toMatchObject({ code: 'invalid_request' });
		await expect(busy.port.request('save', { ...saveRequest(), chatId: 'x' })).rejects.toMatchObject({ code: 'invalid_request' });
		none.dispose(); busy.dispose();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted
	it('reports stage durations per plan kind, numbers only', async () => {
		const h = draftsHarness({ prepare: async (effect) => { await effect(plan('capture_draft')); await effect(plan('store_draft')); } });
		const { port, dispose } = installUnit(h.deps);
		const saved = await port.request('save', saveRequest());
		expect(Object.keys(saved.timing.effectMs).sort()).toEqual(['capture_draft', 'store_draft']);
		expect(saved.timing.prepareMs).toBeGreaterThanOrEqual(saved.timing.effectMs.capture_draft);
		expect(JSON.stringify(saved.timing)).not.toMatch(/Hello|ct-|[a-f0-9]{8}-/);
		dispose();
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('frees prepared writes on release and when the generation ends', async () => {
		const h = draftsHarness();
		const { port, controller } = installUnit(h.deps);
		await port.request('save', saveRequest());
		await expect(port.request('release', { resourceId: RESOURCE })).resolves.toEqual({ released: true });
		expect(h.writes[0].freed).toBe(true);
		await port.request('save', saveRequest());
		controller.abort();
		expect(h.writes[1].freed).toBe(true);
	});
});

function fakeWorker(installers: UnitInstallers) {
	const listeners: Record<string, ((event: Event) => void)[]> = { message: [], error: [], messageerror: [] };
	const emit = (type: string, event: Event) => { for (const listener of listeners[type]) listener(event); };
	const router = createSharedWorkerRouter({ installers, loadBinding: async () => ({ wasm: true }),
		reply: (reply) => queueMicrotask(() => emit('message', { data: reply } as MessageEvent)) });
	const endpoint: SharedWorkerEndpoint = {
		postMessage(message, transfer) { void router.handle(message, transfer as MessagePort[]); },
		addEventListener(type, listener) { listeners[type].push(listener); },
		terminate() {}
	};
	return endpoint;
}

describe('rust draft route', () => {
	let unregister: (() => void) | null = null;
	afterEach(() => { unregister?.(); unregister = null; resetRustDraftRouteForTests(); delete document.documentElement.dataset.rustCoreDraft; });
	const input = (send: () => Promise<void>) => ({ chatId: CHAT, markdown: 'Hello body', preview: 'Hello preview', workspaceEpoch: 0, teamId: null, createChat: false, send });

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('fails marked, with nothing written, when no shared core is registered or bound', async () => {
		await expect(saveDraftWithRustCore(input(async () => {}))).resolves.toEqual({ kind: 'failed', code: 'rust_core_not_enabled' });
		expect(document.documentElement.dataset.rustCoreDraft).toBe('rust-failed-rust_core_not_enabled');
		unregister = registerSharedRustCore(createSharedCoreClient(() => fakeWorker({})));
		await expect(saveDraftWithRustCore(input(async () => {}))).resolves.toEqual({ kind: 'failed', code: 'core_unbound' });
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('saves through the unit, sends the ciphertext and acknowledges it', async () => {
		const h = draftsHarness();
		const core = createSharedCoreClient(() => fakeWorker({ drafts: (context) => installDraftsUnit(context, h.deps) }));
		unregister = registerSharedRustCore(core);
		await core.bind(PRINCIPAL);
		const sent: unknown[] = [];
		const outcome = await saveDraftWithRustCore(input(async () => { sent.push('sent'); }));
		expect(outcome.kind).toBe('saved');
		if (outcome.kind !== 'saved') return;
		expect(outcome.version).toBe(7);
		await outcome.synced;
		expect(sent).toEqual(['sent']);
		expect(h.writes[0].acked).toBe(true);
		expect(document.documentElement.dataset.rustCoreDraft).toBe('rust-synced');
		expect(core.busy).toBe(false);
		const timing = performance.getEntriesByName('openmates:rust:draft-timing').pop() as PerformanceMark;
		expect(timing.detail).toEqual(expect.objectContaining({ firstOnUnit: true, unitOpenMs: expect.any(Number), requestMs: expect.any(Number), borrowWaitMs: expect.any(Number) }));
	});

	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('routes shape refusals to TS and keeps failures and send errors explicit', async () => {
		const shape = draftsHarness({ refuse: 'browser_draft_existing_personal_required' });
		let deps = shape.deps;
		const core = createSharedCoreClient(() => fakeWorker({ drafts: (context) => installDraftsUnit(context, deps) }));
		unregister = registerSharedRustCore(core);
		await core.bind(PRINCIPAL);
		await expect(saveDraftWithRustCore(input(async () => {}))).resolves.toEqual({ kind: 'failed', code: 'browser_draft_existing_personal_required' });
		resetRustDraftRouteForTests();
		const sendFails = draftsHarness();
		deps = sendFails.deps;
		const outcome = await saveDraftWithRustCore(input(async () => { throw new Error('ws_closed'); }));
		expect(outcome.kind).toBe('saved');
		if (outcome.kind !== 'saved') return;
		await expect(outcome.synced).rejects.toThrow('ws_closed');
		await vi.waitFor(() => expect(sendFails.writes[0].freed).toBe(true));
		expect(sendFails.writes[0].acked).toBe(false);
		expect(document.documentElement.dataset.rustCoreDraft).toBe('rust-local');
		resetRustDraftRouteForTests();
		deps = draftsHarness({ ackFails: true }).deps;
		const delivered = await saveDraftWithRustCore(input(async () => {}));
		if (delivered.kind !== 'saved') throw new Error('expected a Rust save');
		await expect(delivered.synced, 'a refused ack after delivery does not mark the draft unsaved').resolves.toBeUndefined();
		expect(document.documentElement.dataset.rustCoreDraft).toBe('rust-ack-failed-draft_ack_failed');
		resetRustDraftRouteForTests();
		deps = draftsHarness({ refuse: 'unavailable', prepare: async (effect) => { await effect(plan('store_draft')); } }).deps;
		await expect(saveDraftWithRustCore(input(async () => {}))).resolves.toEqual({ kind: 'failed', code: 'draft_prepare_unavailable_after_store_draft' });
		expect(document.documentElement.dataset.rustCoreDraft).toBe('rust-failed-draft_prepare_unavailable_after_store_draft');
	});

	// contract-test: supporting surface=gui.web assertions=drafts.persistence.local-first-encrypted,drafts.sync.version-authoritative
	it('saves once more through Rust when the row changed right after its committed write, and fails if it changes again', async () => {
		const writeThenReadback = async (effect: (plan: string) => Promise<string>) => { await effect(plan('capture_draft')); await effect(plan('store_draft')); await effect(plan('readback_draft')); };
		let h = draftsHarness({ readbackFailures: 1, prepare: writeThenReadback });
		const core = createSharedCoreClient(() => fakeWorker({ drafts: (context) => installDraftsUnit(context, h.deps) }));
		unregister = registerSharedRustCore(core);
		await core.bind(PRINCIPAL);
		const sent: unknown[] = [];
		const outcome = await saveDraftWithRustCore(input(async () => { sent.push('sent'); }));
		expect(outcome.kind, 'a post-commit readback conflict is retried by Rust, never routed to TS').toBe('saved');
		if (outcome.kind !== 'saved') return;
		await outcome.synced;
		expect(h.plans.filter((kind) => kind === 'store_draft')).toHaveLength(2);
		expect(sent).toEqual(['sent']);
		expect(document.documentElement.dataset.rustCoreDraft).toBe('rust-synced');
		const timing = performance.getEntriesByName('openmates:rust:draft-timing').pop() as PerformanceMark;
		expect((timing.detail as { attempts: number }).attempts).toBe(2);
		resetRustDraftRouteForTests();
		h = draftsHarness({ readbackFailures: 2, prepare: writeThenReadback });
		await expect(saveDraftWithRustCore(input(async () => {}))).resolves.toEqual({ kind: 'failed', code: 'draft_effect_readback_draft' });
		expect(h.plans.filter((kind) => kind === 'store_draft'), 'bounded: one retry only').toHaveLength(2);
		expect(core.busy).toBe(false);
	});
});

describe('chats_db draft projection', () => {
	// contract-test: supporting surface=gui.web assertions=sdk.client.thin-platform-boundary,drafts.persistence.local-first-encrypted
	it('projects undefined fields left by a TS draft clear as absent so the JSON packet keeps {present, value}', () => {
		const projection = draftProjection({ chat_id: CHAT, draft_v: 3, encrypted_draft_md: undefined, encrypted_draft_preview: undefined });
		expect(projection.encrypted_draft_md).toEqual({ present: false, value: null });
		expect(projection.draft_v).toEqual({ present: true, value: 3 });
		const wire = JSON.parse(JSON.stringify(projection)) as Record<string, Record<string, unknown>>;
		for (const field of Object.values(wire)) expect(Object.keys(field).sort()).toEqual(['present', 'value']);
	});
});
