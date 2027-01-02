/**
 * The shared encryption core for the length of one call. The call engine builds its turns in
 * the core and ends by itself when the page offers it no server-checked session. The app gets
 * one from its main page, which is not mounted here.
 *
 * Registered at the tap, opened only when the engine asks (so a call without a microphone opens
 * nothing), closed with the call. A session the page already offers is used and left alone. The
 * chat history source, the local session and the app's start-up work are not touched.
 *
 * Right after the page has loaded, it still confirms the sign-in. A session that opens meanwhile
 * is refused because the sign-in state changed under it. A tap in that second must not end the
 * call, so opening starts over with all its checks. What the server rejects is never tried again.
 */
import { get } from 'svelte/store';
import { userProfile } from '@openmates/ui/src/stores/userProfile';
import { registerSocketFrameSink } from '@openmates/ui/src/services/rustCore/socketFrameForwarder';
import {
	currentPrincipalBinder,
	notifyServerCheckedSession,
	onServerCheckedSessionRegistration,
	registerServerCheckedSession
} from '@openmates/ui/src/services/rustCore/host/serverSessionRegistry';
import type { ProductionSavedChatSession } from '@openmates/ui/src/services/rustCore/secondDeviceSavedChatSession';

/** The page's own state was not settled; none of these comes from the server saying no. */
const UNSETTLED = new Set(['unavailable', 'invalidated_snapshot', 'cancelled']);
/** Waits between the attempts. The engine itself gives up after ten seconds. */
const RETRY_DELAYS_MS = [100, 200, 400, 800, 1_500, 2_500];

/** Closes what this call opened; null while no call has registered anything. */
let closeOwn: (() => void) | null = null;

/** The app registers its frame sink and this hook together, so the hook tells for both. */
function pageOffersSession(): boolean {
	let offered = false;
	onServerCheckedSessionRegistration(() => (offered = true))();
	return offered;
}

function mark(stage: 'opened' | 'closed' | 'reused' | 'retried'): void {
	performance.mark(`openmates:timeline:call-core-${stage}`);
}

export function openCallCore(): void {
	if (import.meta.env.VITE_OPENMATES_RUST_CORE !== '1' || closeOwn) return;
	if (pageOffersSession()) {
		mark('reused');
		return;
	}
	const lifetime = new AbortController();
	let session: ProductionSavedChatSession | null = null;
	let opening: Promise<void> | null = null;
	let selected = '';
	// The session answers one request at a time.
	let queue: Promise<unknown> = Promise.resolve();

	const live = () => (session && !session.signal.aborted ? session : null);

	async function open(account: string): Promise<void> {
		// The loader registers the account binder; binding the bound account again changes nothing.
		const { createRustSecondDeviceSession } = await import('$lib/rustCore/rustCoreLoader');
		const bind = currentPrincipalBinder();
		if (!bind) throw new Error('unavailable');
		await bind(account);
		if (lifetime.signal.aborted) throw new Error('cancelled');
		const created = await createRustSecondDeviceSession({
			signal: lifetime.signal,
			currentSelection: () => ({ chatId: selected, selectionGeneration: 0, revision: 0 })
		});
		if (lifetime.signal.aborted) {
			created.close();
			throw new Error('cancelled');
		}
		session = created;
		mark('opened');
		notifyServerCheckedSession();
	}

	/** The tap belongs to one account, so another sign-in meanwhile ends the attempts. */
	async function openWhenSettled(): Promise<void> {
		let caller = '';
		for (let attempt = 0; ; attempt++) {
			const account = get(userProfile).user_id ?? '';
			caller ||= account;
			try {
				if (!account || account !== caller) throw new Error(caller ? 'account_changed' : 'unavailable');
				return await open(account);
			} catch (error) {
				const settled = !(error instanceof Error) || !UNSETTLED.has(error.message);
				if (settled || lifetime.signal.aborted || attempt >= RETRY_DELAYS_MS.length) throw error;
				mark('retried');
				await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
				if (lifetime.signal.aborted) throw new Error('cancelled');
			}
		}
	}

	const ensure = (): Promise<void> => {
		if (lifetime.signal.aborted) return Promise.reject(new Error('cancelled'));
		if (live()) return Promise.resolve();
		opening ??= openWhenSettled().finally(() => (opening = null));
		return opening;
	};

	const request = <T>(send: (current: ProductionSavedChatSession) => Promise<T>): Promise<T> => {
		const run = queue.then(() => {
			const current = live();
			if (!current) throw new Error('session_expired');
			return send(current);
		});
		queue = run.catch(() => undefined);
		return run;
	};

	const unregisterSink = registerSocketFrameSink({
		hasServerSession: () => live() !== null,
		hasLocalSession: () => false,
		ensureServerSession: ensure,
		ingest: (frames) => request((current) => current.ingestSocketFrames(frames)),
		admit: (chatId, teamId) =>
			request((current) => {
				selected = chatId;
				return current.admitChat(chatId, teamId);
			})
	});
	const unregisterHook = registerServerCheckedSession(ensure);

	closeOwn = () => {
		closeOwn = null;
		unregisterHook();
		unregisterSink();
		lifetime.abort();
		if (session) {
			session.close();
			mark('closed');
		}
	};
}

export function closeCallCore(): void {
	closeOwn?.();
}
