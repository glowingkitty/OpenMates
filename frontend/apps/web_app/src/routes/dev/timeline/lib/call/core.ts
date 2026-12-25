/**
 * The shared encryption core for the length of one call. The call engine builds its turns in
 * the core and ends by itself when the page offers it no server-checked session. The app gets
 * one from its main page, which is not mounted here.
 *
 * Registered at the tap, opened only when the engine asks (so a call without a microphone opens
 * nothing), closed with the call. A session the page already offers is used and left alone. The
 * chat history source, the local session and the app's start-up work are not touched.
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

/** Closes what this call opened; null while no call has registered anything. */
let closeOwn: (() => void) | null = null;

/** The app registers its frame sink and this hook together, so the hook tells for both. */
function pageOffersSession(): boolean {
	let offered = false;
	onServerCheckedSessionRegistration(() => (offered = true))();
	return offered;
}

function mark(stage: 'opened' | 'closed' | 'reused'): void {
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

	async function open(): Promise<void> {
		// The loader registers the account binder; binding the bound account again changes nothing.
		const { createRustSecondDeviceSession } = await import('$lib/rustCore/rustCoreLoader');
		const account = get(userProfile).user_id;
		const bind = currentPrincipalBinder();
		if (!account || !bind) throw new Error('unavailable');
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

	const ensure = (): Promise<void> => {
		if (lifetime.signal.aborted) return Promise.reject(new Error('cancelled'));
		if (live()) return Promise.resolve();
		opening ??= open().finally(() => (opening = null));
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
