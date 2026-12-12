/**
 * Web login, session restore and logout through the shared Rust core.
 *
 * The account logic runs in Rust (`openmates_sdk::web_auth` in a Worker); this
 * module is the thin browser adapter: it executes the exact requests Rust
 * describes with the page's credentialed Fetch, and carries cross-tab frames
 * over BroadcastChannel. Forms, stores, IndexedDB/CryptoKey persistence and
 * navigator.credentials stay in TS. Without a `window` (SSR) the core is not
 * started: `rustAuthEnabled()` only guards the start-up helpers there; it never
 * selects a TypeScript auth path.
 */
import { getApiEndpoint } from '../../config/api';
import { readOriginalFirstSessionCheck } from './originalFirstSessionSource';
import type { RustAuthClient } from './auth/authClient';
import type { DirectChatCall } from './auth/directChatOps';
import type { PairReceiverCall } from './auth/pairReceiverOps';
import { authFlowActive, primeSignupPath } from './auth/flowPush';
import { PAGE_ORIGIN_PLACEHOLDER, type AuthHttpReply, type AuthHttpRequest, type PasswordLoginResult } from './auth/authProtocol';

const LOGOUT_CHANNEL = 'openmates-auth-v1';

let testClient: RustAuthClient | null = null;
let client: Promise<RustAuthClient> | null = null;

/** True when a Worker exists to start (browser, or a test client): the SSR guard for start-up helpers. */
export function rustAuthEnabled(): boolean {
	return testClient !== null || authFlowActive();
}

/** Test seam: inject a synthetic client (null restores the Worker-backed one). */
export function setRustAuthClientForTesting(next: RustAuthClient | null): void {
	testClient = next;
	client = null;
	sharedLogoutChannel?.close();
	sharedLogoutChannel = null;
}

/** Executes one Rust-described request exactly like the deployed TS fetch calls. */
export async function executeAuthRequest(request: AuthHttpRequest, signal?: AbortSignal): Promise<AuthHttpReply> {
	const headers: Record<string, string> = {};
	for (const [name, value] of request.headers) headers[name] = value === PAGE_ORIGIN_PLACEHOLDER ? window.location.origin : value;
	const init: RequestInit = { method: request.method, headers, credentials: 'include' };
	if (request.body !== null) init.body = request.body;
	if (signal) init.signal = signal;
	const response = await fetch(getApiEndpoint(request.path), init);
	return { status: response.status, body: await response.text() };
}

let users = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Idle time before an unused Worker is closed. Chrome writes the compiled WASM
 * to its code cache only after the module has been alive for ~2 s; a Worker
 * closed sooner makes every page load recompile the module from scratch.
 */
const WORKER_IDLE_MS = 4000;
/** Flag builds: a login derived keys in the shared realm since it was last retired. */
let keysDerived = false;
/** Flag builds: longest wait for other auth calls before a retirement proceeds. */
const DRAIN_LIMIT_MS = 5000;
/** Flag builds: resolved whenever an auth operation ends (see `retireWhenDrained`). */
let drainWaiters: (() => void)[] = [];

/**
 * Flag builds: terminate the shared Rust core Worker and respawn it unbound, so
 * key material a login derived in its WASM memory does not outlive the login
 * (`force`: also while a principal is bound, i.e. on logout). Waits until at
 * most `own` auth operations (the caller's) are running, at most
 * DRAIN_LIMIT_MS, then terminates synchronously, so other auth calls are not
 * cut off by the retirement and a hung call cannot keep the realm alive.
 */
async function retireWhenDrained(force: boolean, own: number): Promise<void> {
	const { loadSharedAuthRealm } = await import('./auth/authWorkerPort');
	const realm = await loadSharedAuthRealm();
	const deadline = Date.now() + DRAIN_LIMIT_MS;
	while (users > own && Date.now() < deadline) {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, deadline - Date.now());
			drainWaiters.push(() => { clearTimeout(timer); resolve(); });
		});
	}
	keysDerived = false;
	realm.retire({ force });
}

/** Each operation holds the Worker; the last one to finish releases it. */
function core(): Promise<RustAuthClient> {
	users++;
	if (idleTimer !== null) { clearTimeout(idleTimer); idleTimer = null; }
	if (testClient) return Promise.resolve(testClient);
	if (!client) {
		// A closed client (idle close, protocol failure, shared Worker crash or
		// retirement) is dropped, so the next operation opens a fresh unit port.
		const opening: Promise<RustAuthClient> = import('./auth/authWorkerPort').then(({ createSharedAuthClient }) =>
			createSharedAuthClient((request) => executeAuthRequest(request), () => { if (client === opening) client = null; }));
		opening.catch(() => { if (client === opening) client = null; });
		client = opening;
	}
	return client;
}

/** Release the Worker (and its WASM memory, e.g. the 64 MiB Argon2 arena) once idle. */
function retire(): void {
	users = Math.max(0, users - 1);
	if (drainWaiters.length > 0) {
		const waiting = drainWaiters;
		drainWaiters = [];
		for (const resolve of waiting) resolve();
	}
	if (users > 0 || testClient || !client || idleTimer !== null) return;
	idleTimer = setTimeout(() => {
		idleTimer = null;
		if (users > 0 || !client) return;
		const closing = client;
		client = null;
		void closing.then((active) => active.close(), () => undefined);
		if (keysDerived) {
			void retireWhenDrained(false, 0).catch((error: unknown) => console.warn('[RustAuth] shared core retirement failed:', error instanceof Error ? error.message : 'unknown'));
		}
	}, WORKER_IDLE_MS);
}

/** Start the Worker early so the first auth call does not pay WASM start-up. */
export function prewarmRustAuth(): void {
	if (!rustAuthEnabled()) return;
	// A #signup/... deep link is routed with synchronous reads later; have Rust answer for it now.
	if (window.location.hash.startsWith('#signup/')) void primeSignupPath(window.location.hash.substring(1));
	void core().catch(() => undefined);
	retire(); // Warm-up does not hold the Worker: it closes after the idle time unless an operation starts.
}

/**
 * One Direct-chat key operation in the shared Rust core (enrolment bodies, identity unlock,
 * chat-key open, seal, verify, upgrade plan). Rust refusals arrive as the fixed code `direct_chat`.
 */
export async function callRustDirectChat<T>(call: DirectChatCall): Promise<T> {
	try {
		return await (await core()).call<T>({ op: 'direct_chat', ...call });
	} finally {
		retire();
	}
}

// ------------------------------------------------------------------ login ---

export interface RustPasswordLoginInput {
	email: string;
	password: string;
	sessionId: string;
	userEmailSalt: string;
	emailEncryptionKey: string | null;
	stayLoggedIn: boolean;
	tfa: { code: string; type: 'otp' | 'backup' } | null;
}
export interface RustPasswordLoginOutcome {
	kind: PasswordLoginResult['kind'];
	status: number;
	ok: boolean;
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- login responses contain method-specific user fields, as in passwordV2.ts.
	data: Record<string, any>;
	key: CryptoKey | null;
	credentialVersion: number | null;
	code: string | null;
}

function toOutcome(result: PasswordLoginResult): RustPasswordLoginOutcome {
	return {
		kind: result.kind, status: result.status, ok: result.status >= 200 && result.status < 300,
		data: JSON.parse(result.data) ?? {}, key: result.key ?? null,
		credentialVersion: result.credentialVersion ?? null, code: result.code ?? null,
	};
}

/**
 * Flag builds: a login derived keys in the shared realm. It is retired once auth
 * is idle unless the page bound a principal meanwhile (the realm then belongs
 * to that session and is terminated on logout or account switch). Retiring it
 * right after a successful login would cut off the crypto and core units the
 * page starts for the new session and recompile the WASM on the hot path.
 */
function afterKeyDerivingLogin(): void {
	keysDerived = true;
}

/** Password (+ optional OTP/backup code) step: challenge, proof, v2/v1 login and key unwrap in Rust. */
export async function rustPasswordLogin(input: RustPasswordLoginInput): Promise<RustPasswordLoginOutcome> {
	try {
		const result = await (await core()).call<PasswordLoginResult>({
			op: 'password_login',
			input: { email: input.email, sessionId: input.sessionId, userEmailSalt: input.userEmailSalt,
				emailEncryptionKey: input.emailEncryptionKey, stayLoggedIn: input.stayLoggedIn, codeType: input.tfa?.type ?? null },
			password: input.password,
			tfa: input.tfa?.code ?? null,
		});
		if (!testClient) afterKeyDerivingLogin();
		return toOutcome(result);
	} finally {
		retire();
	}
}

export interface RustRecoveryLoginInput {
	email: string;
	recoveryKey: string;
	sessionId: string;
	userEmailSalt: string;
	emailEncryptionKey: string | null;
	stayLoggedIn: boolean;
}
/** Recovery-key login: lookup hash, the login request and the PBKDF2 unwrap in Rust. */
export async function rustRecoveryKeyLogin(input: RustRecoveryLoginInput): Promise<RustPasswordLoginOutcome> {
	try {
		const result = await (await core()).call<PasswordLoginResult>({
			op: 'recovery_login',
			input: { email: input.email, sessionId: input.sessionId, userEmailSalt: input.userEmailSalt,
				emailEncryptionKey: input.emailEncryptionKey, stayLoggedIn: input.stayLoggedIn },
			recoveryKey: input.recoveryKey,
		});
		if (!testClient) afterKeyDerivingLogin();
		return toOutcome(result);
	} finally {
		retire();
	}
}

// ---------------------------------------------------------------- session ---

export type RustSessionDecision =
	| { kind: 'unreachable'; status: number }
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the session payload is the existing SessionCheckResult shape.
	| { kind: 'expired' | 'authenticated' | 'unauthenticated'; data: Record<string, any> }
	| { kind: 'device_verification'; verification: '2fa' | 'passkey'; reason: string; password_fallback_available: boolean;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above.
		password_credential_version: number | null; data: Record<string, any> };

/** The page classifies the normal session response with Rust. A returning page
 * may obtain the original response from its saved-chat Worker under the same cross-tab lock. */
export async function rustSessionCheck(input: {
	deviceSignals: Record<string, string | null>; sessionId: string; signal: AbortSignal;
	original?: {
		deadlineEpochMs: number;
		isCurrent(): boolean;
		pageFallback(run: () => Promise<RustSessionDecision>): Promise<RustSessionDecision>;
	};
}): Promise<RustSessionDecision> {
	const original = input.original && !testClient ? await readOriginalFirstSessionCheck({
		deadlineEpochMs: input.original.deadlineEpochMs, isCurrent: input.original.isCurrent,
		endpoint: getApiEndpoint('/v1/auth/session'), appOrigin: window.location.origin,
		sessionId: input.sessionId, deviceSignals: input.deviceSignals, signal: input.signal,
	}) : null;
	try {
		const auth = await core();
		if (original) return await auth.call<RustSessionDecision>({
			op: 'classify_session', status: original.httpStatus ?? 0, body: JSON.stringify(original.data),
		});
		const run = async () => {
			if (input.signal.aborted || (input.original && !input.original.isCurrent())) throw new Error('cancelled');
			const request = await auth.call<AuthHttpRequest>({ op: 'session_request', signals: JSON.stringify(Object.entries(input.deviceSignals)), sessionId: input.sessionId });
			if (input.signal.aborted || (input.original && !input.original.isCurrent())) throw new Error('cancelled');
			const reply = await executeAuthRequest(request, input.signal);
			return auth.call<RustSessionDecision>({ op: 'classify_session', status: reply.status, body: reply.body });
		};
		return await (input.original ? input.original.pageFallback(run) : run());
	} finally {
		retire();
	}
}

export interface RustMissingKeyContext {
	alreadyForced: boolean; sharedChatSession: boolean; pairLoginPending: boolean;
	ogImageMode: boolean; hadLocalSession: boolean; storageEvicted: boolean;
}
export interface RustMissingKeyPlan {
	setForced: boolean; clearActiveChat: boolean; notify: 'storage_evicted' | 'session_ended' | null;
	destructiveLogout: boolean; deleteCookies: boolean;
}
/** Forced-logout policy for an authenticated session without a local master key. */
export async function rustMissingKeyPlan(context: RustMissingKeyContext): Promise<RustMissingKeyPlan> {
	try {
		return await (await core()).call<RustMissingKeyPlan>({ op: 'missing_key_plan', context: JSON.stringify(context) });
	} finally {
		retire();
	}
}

// ----------------------------------------------------------------- logout ---

const tabId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '';

type LogoutServerStep = { kind: 'skip_newer_login' } | { kind: 'none' } | { kind: 'request'; request: AuthHttpRequest; broadcast: boolean };
export type RustLogoutServerResult = { kind: 'skip_newer_login' | 'none' } | { kind: 'sent'; ok: boolean; status: number };

type LogoutInput = { captured: number; current: () => number; skipServerLogout: boolean; policyViolation: boolean };

async function logoutStep(auth: RustAuthClient, input: LogoutInput): Promise<LogoutServerStep> {
	return auth.call<LogoutServerStep>({ op: 'logout_server_step', captured: input.captured, current: input.current(),
		skipServerLogout: input.skipServerLogout, policyViolation: input.policyViolation });
}

/**
 * Tells peer tabs to drop their local session as soon as this tab's local
 * logout ran (Rust decides whether this logout revokes the shared session).
 * Peers then close their databases, so this tab's IndexedDB deletion, which
 * precedes the server request, is not blocked by their open connections.
 */
export async function rustAnnounceLogout(input: LogoutInput): Promise<boolean> {
	if (!tabId || typeof BroadcastChannel === 'undefined') return false;
	try {
		const auth = await core();
		const step = await logoutStep(auth, input);
		if (step.kind !== 'request' || !step.broadcast) return false;
		logoutChannel().postMessage(await auth.call<string>({ op: 'logout_frame', tabId }));
		return true;
	} finally {
		retire();
	}
}

/** Server half of logout: Rust decides (generation guard, plain/policy request); the page sends it. */
export async function rustLogoutServer(input: LogoutInput & { signal: AbortSignal }): Promise<RustLogoutServerResult> {
	try {
		const step = await logoutStep(await core(), input);
		if (step.kind !== 'request') return step;
		const reply = await executeAuthRequest(step.request, input.signal);
		return { kind: 'sent', ok: reply.status >= 200 && reply.status < 300, status: reply.status };
	} finally {
		retire();
		// Flag builds: logout ends the account's shared realm (no newer login started meanwhile).
		if (!testClient && input.current() === input.captured) {
			await retireWhenDrained(true, Number.POSITIVE_INFINITY);
		}
	}
}

export async function rustLogoutMayDeleteCookies(captured: number, current: number): Promise<boolean> {
	try {
		return await (await core()).call<boolean>({ op: 'logout_may_delete_cookies', captured, current });
	} finally {
		retire();
	}
}

// One long-lived channel per tab: posting and closing a fresh channel at once
// can drop the frame before it leaves this tab.
let sharedLogoutChannel: BroadcastChannel | null = null;
function logoutChannel(): BroadcastChannel {
	sharedLogoutChannel ??= new BroadcastChannel(LOGOUT_CHANNEL);
	return sharedLogoutChannel;
}

let crossTabInstalled = false;
/** Peer-tab logout: a Rust-accepted frame runs the local logout without a second server request. */
export function installRustCrossTabLogout(onPeerLogout: () => void): void {
	if (crossTabInstalled || !rustAuthEnabled() || typeof BroadcastChannel === 'undefined' || !tabId) return;
	crossTabInstalled = true;
	logoutChannel().addEventListener('message', (event: MessageEvent<unknown>) => {
		if (typeof event.data !== 'string' || event.data.length > 512) return;
		const frame = event.data;
		void core()
			.then((auth) => auth.call<boolean>({ op: 'accept_logout_frame', frame, ownTabId: tabId }))
			.then((accepted) => { if (accepted) onPeerLogout(); })
			.catch((error: unknown) => console.warn('[RustAuth] peer logout frame refused:', error instanceof Error ? error.message : 'unknown'))
			.finally(retire);
	});
}

// ------------------------------------------------------------- flow policy ---

/**
 * Signup step routing, pair-session policy and the recovery-key print page,
 * evaluated by shared Rust (`web_auth_flow`) on the shared Worker. Flag builds
 * only: callers never fall back to TS here.
 */
export async function rustAuthFlow<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
	try {
		return await (await core()).call<T>({ op: 'flow', name, args: JSON.stringify(args) });
	} finally {
		retire();
	}
}

// ------------------------------------------------------------ pair approver ---

export interface RustPairApproverFields {
	token: string;
	session_id: string;
	receiver_token_hash: string;
	authorizer_user_id: string;
	auto_logout_minutes: number | null;
}
export interface RustPairApproverBundle {
	master_key_exported: string;
	user_email_salt: string;
	hashed_email: string;
	user_id: string;
	account_context?: Record<string, string>;
}
export interface RustPairApproverSeal {
	protocol_version: 2 | 3;
	encrypted_bundle: string;
	iv: string;
	pq_ct: string | null;
	grant_hash: string;
}
/** One approver exchange; secrets stay in the shared Worker, this holds an integer handle. */
export interface RustPairApprover {
	readonly pin: string;
	readonly protocolVersion: 2 | 3;
	receiveRequest(ke1: string): Promise<string>;
	verifyFinish(ke3: string): Promise<void>;
	seal(bundle: RustPairApproverBundle): Promise<RustPairApproverSeal>;
	abort(): Promise<void>;
}

/**
 * Starts a pairing approver in the Rust core (OPAQUE server role, context v2/v3,
 * bundle sealing). `receiverPqPublicKey` selects v3. The Worker is held until
 * the exchange is sealed or aborted, so its OPAQUE state survives the idle close.
 */
export async function openRustPairApprover(fields: RustPairApproverFields, receiverPqPublicKey: string | null): Promise<RustPairApprover> {
	const worker = await core(); // Held (not retired) until the exchange ends.
	let handle: number;
	let pin: string;
	let protocolVersion: 2 | 3;
	try {
		({ handle, pin, protocolVersion } = await worker.call<{ handle: number; pin: string; protocolVersion: 2 | 3 }>(
			{ op: 'pair_approver', action: 'open', args: JSON.stringify(fields), pqKey: receiverPqPublicKey }));
	} catch (error) {
		retire();
		throw error;
	}
	let open = true;
	const release = () => { if (open) { open = false; retire(); } };
	const step = async <T>(action: 'request' | 'finish' | 'seal', args: string): Promise<T> => {
		if (!open) throw new Error('Pairing exchange closed');
		try {
			const value = await worker.call<T>({ op: 'pair_approver', action, handle, args });
			if (action === 'seal') release();
			return value;
		} catch (error) {
			release(); // Rust closes a failed exchange.
			throw error;
		}
	};
	return {
		pin, protocolVersion,
		receiveRequest: (ke1) => step<string>('request', ke1),
		verifyFinish: async (ke3) => { await step<boolean>('finish', ke3); },
		seal: (bundle) => step<RustPairApproverSeal>('seal', JSON.stringify(bundle)),
		abort: async () => {
			if (!open) return;
			try { await worker.call({ op: 'pair_approver', action: 'abort', handle }); } catch { /* Worker already gone: nothing left to zeroize. */ } finally { release(); }
		},
	};
}

export type RustPairReceiverFields = RustPairApproverFields;
/** Decrypted pairing bundle; the page needs it to store the paired session. Never log it. */
export interface RustPairBundle {
	protocol_version: 2 | 3;
	master_key_exported: string;
	grant_secret: string;
	user_email_salt: string;
	hashed_email: string;
	user_id: string;
	account_context?: Record<string, string>;
}
/** One receiver exchange; OPAQUE state and the X-Wing seed stay in the shared Worker. */
export interface RustPairReceiver {
	/** Receiver capability (bearer for receiver requests) and its hash for initiate. */
	readonly secret: string;
	readonly hash: string;
	/** X-Wing public key to post at initiate, or null when no offer is made. */
	readonly pqPublicKey: string | null;
	/** The relay refused the offer (server predates v3): continue as v2. */
	declineOffer(): Promise<void>;
	start(fields: RustPairReceiverFields, pin: string): Promise<string>;
	respond(ke2: string, negotiated: number | null): Promise<string>;
	decrypt(encrypted: string, iv: string, pqCt: string | null, negotiated: number | null): Promise<RustPairBundle>;
	abort(): Promise<void>;
}

/**
 * Starts a pairing receiver in the Rust core (OPAQUE client role, X-Wing offer for
 * pairing v3, bundle decryption). The Worker is held until the exchange is
 * decrypted or aborted, so its state survives the idle close.
 */
export async function openRustPairReceiver(offerPq = true): Promise<RustPairReceiver> {
	const worker = await core(); // Held (not retired) until the exchange ends.
	let opened: { handle: number; secret: string; hash: string; pqPublicKey: string | null };
	try {
		opened = await worker.call<typeof opened>({ op: 'pair_receiver', action: 'open', offerPq });
	} catch (error) {
		retire();
		throw error;
	}
	const { handle } = opened;
	let open = true;
	const release = () => { if (open) { open = false; retire(); } };
	const step = async <T>(call: PairReceiverCall, last = false): Promise<T> => {
		if (!open) throw new Error('Pairing exchange closed');
		try {
			const value = await worker.call<T>({ op: 'pair_receiver', ...call });
			if (last) release();
			return value;
		} catch (error) {
			release(); // Rust closes a failed exchange.
			throw error;
		}
	};
	return {
		secret: opened.secret, hash: opened.hash, pqPublicKey: opened.pqPublicKey,
		declineOffer: async () => { await step<boolean>({ action: 'decline', handle }); },
		start: (fields, pin) => step<string>({ action: 'start', handle, fields: JSON.stringify(fields), pin }),
		respond: (ke2, negotiated) => step<string>({ action: 'respond', handle, ke2, negotiated }),
		decrypt: (encrypted, iv, pqCt, negotiated) => step<RustPairBundle>({ action: 'decrypt', handle, encrypted, iv, pqCt, negotiated }, true),
		abort: async () => {
			if (!open) return;
			try { await worker.call({ op: 'pair_receiver', action: 'abort', handle }); } catch { /* Worker already gone: nothing left to zeroize. */ } finally { release(); }
		},
	};
}
