// contract-test-file: tooling
/** The call's core session: opened on demand, closed with the call, never the app's own. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const order: string[] = [];
const session = {
	signal: new AbortController().signal,
	close: vi.fn(() => order.push('close')),
	admitChat: vi.fn(async (chatId: string) => (order.push(`admit:${chatId}`), {})),
	ingestSocketFrames: vi.fn(async () => ({}))
};
const create = vi.fn(async (_input: { signal: AbortSignal }) => (order.push('open'), session));
const bind = vi.fn(async (account: string) => void order.push(`bind:${account}`));

vi.mock('@openmates/ui/src/stores/userProfile', async () => {
	const { writable } = await import('svelte/store');
	return { userProfile: writable({ user_id: 'account-1' }) };
});
vi.mock('$lib/rustCore/rustCoreLoader', () => ({ createRustSecondDeviceSession: create }));
vi.mock('@openmates/ui/src/services/rustCore/host/serverSessionRegistry', () => {
	let hook: (() => Promise<void>) | null = null;
	return {
		currentPrincipalBinder: () => bind,
		notifyServerCheckedSession: () => {},
		onServerCheckedSessionRegistration: (listener: () => void) => (hook && listener(), () => {}),
		registerServerCheckedSession: (next: () => Promise<void>) => {
			hook = next;
			return () => void (hook === next && (hook = null));
		},
		currentHook: () => hook
	};
});
vi.mock('@openmates/ui/src/services/rustCore/socketFrameForwarder', () => {
	let sink: unknown = null;
	return {
		registerSocketFrameSink: (next: unknown) => {
			sink = next;
			return () => void (sink === next && (sink = null));
		},
		currentSink: () => sink
	};
});

type Sink = { ensureServerSession(): Promise<void>; admit(chat: string, team: null): Promise<unknown>; hasServerSession(): boolean };
const registry = (await import('@openmates/ui/src/services/rustCore/host/serverSessionRegistry')) as unknown as {
	currentHook(): (() => Promise<void>) | null;
	registerServerCheckedSession(next: () => Promise<void>): () => void;
};
const forwarder = (await import('@openmates/ui/src/services/rustCore/socketFrameForwarder')) as unknown as {
	currentSink(): Sink | null;
	registerSocketFrameSink(next: unknown): () => void;
};
const { userProfile: profile } = (await import('@openmates/ui/src/stores/userProfile')) as unknown as {
	userProfile: { set(value: { user_id: string }): void };
};
const { openCallCore, closeCallCore } = await import('./core');

describe('call core', () => {
	beforeEach(() => {
		vi.stubEnv('VITE_OPENMATES_RUST_CORE', '1');
		closeCallCore();
		vi.clearAllMocks();
		order.length = 0;
	});

	it('opens nothing until the engine asks, then binds, opens once and admits', async () => {
		openCallCore();
		const sink = forwarder.currentSink()!;
		expect(create).not.toHaveBeenCalled();
		await expect(sink.admit('chat-1', null)).rejects.toThrow('session_expired');
		await Promise.all([sink.ensureServerSession(), registry.currentHook()!()]);
		await sink.admit('chat-1', null);
		expect(order).toEqual(['bind:account-1', 'open', 'admit:chat-1']);
	});

	it('closes and unregisters its own session with the call', async () => {
		openCallCore();
		const sink = forwarder.currentSink()!;
		await sink.ensureServerSession();
		closeCallCore();
		expect(session.close).toHaveBeenCalledTimes(1);
		expect(forwarder.currentSink()).toBeNull();
		expect(registry.currentHook()).toBeNull();
		await expect(sink.ensureServerSession()).rejects.toThrow('cancelled');
	});

	it('closes a session that only arrives after the call has ended', async () => {
		openCallCore();
		let arrive = () => {};
		create.mockImplementationOnce(() => new Promise((resolve) => (arrive = () => resolve(session))));
		const opening = forwarder.currentSink()!.ensureServerSession();
		await vi.waitFor(() => expect(create).toHaveBeenCalled());
		closeCallCore();
		arrive();
		await expect(opening).rejects.toThrow('cancelled');
		expect(session.close).toHaveBeenCalledTimes(1);
	});

	it('starts over while the page is still confirming the sign-in', async () => {
		create.mockRejectedValueOnce(new Error('unavailable')).mockRejectedValueOnce(new Error('invalidated_snapshot'));
		openCallCore();
		await forwarder.currentSink()!.ensureServerSession();
		expect(create).toHaveBeenCalledTimes(3);
		expect(order).toEqual(['bind:account-1', 'bind:account-1', 'bind:account-1', 'open']);
	});

	it('never tries again what the server rejected', async () => {
		create.mockRejectedValueOnce(new Error('session_expired'));
		openCallCore();
		await expect(forwarder.currentSink()!.ensureServerSession()).rejects.toThrow('session_expired');
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('stops trying when the call ends or another account signs in', async () => {
		create.mockRejectedValueOnce(new Error('unavailable'));
		openCallCore();
		const ended = forwarder.currentSink()!.ensureServerSession();
		await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
		closeCallCore();
		await expect(ended).rejects.toThrow();

		create.mockRejectedValueOnce(new Error('unavailable'));
		openCallCore();
		const changed = forwarder.currentSink()!.ensureServerSession();
		await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
		profile.set({ user_id: 'account-2' });
		await expect(changed).rejects.toThrow('account_changed');
		expect(create).toHaveBeenCalledTimes(2);
		profile.set({ user_id: 'account-1' });
	});

	it('uses the session the page already offers and leaves it registered', () => {
		const appHook = async () => {};
		const appSink = {};
		const dropHook = registry.registerServerCheckedSession(appHook);
		const dropSink = forwarder.registerSocketFrameSink(appSink);
		openCallCore();
		closeCallCore();
		expect(create).not.toHaveBeenCalled();
		expect(registry.currentHook()).toBe(appHook);
		expect(forwarder.currentSink()).toBe(appSink);
		dropHook();
		dropSink();
	});
});
