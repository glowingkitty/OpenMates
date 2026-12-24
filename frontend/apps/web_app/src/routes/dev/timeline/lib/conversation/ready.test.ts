/**
 * Words said right after opening the page: they wait for the conversation chat, are never
 * written into a chat this device does not have, and are refused only when the sync does not end.
 */
import { writable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ stored: new Set<string>(), sync: new EventTarget() }));
const profile = writable<{ user_id: string | null }>({ user_id: 'anna' });
/** Like the team store: every change of account or team is counted. */
const team = { teamId: null as string | null, epoch: 0 };
const phased = writable({ initialSyncCompleted: false });

vi.mock('@openmates/ui/src/services/db', () => ({
	chatDB: { getChat: async (id: string) => (h.stored.has(id) ? { chat_id: id } : null) }
}));
vi.mock('@openmates/ui/src/services/chatSyncService', () => ({ chatSyncService: h.sync }));
vi.mock('@openmates/ui/src/stores/phasedSyncStateStore', () => ({ phasedSyncState: phased }));
vi.mock('@openmates/ui/src/stores/teamStore', () => ({
	getActiveTeamContextSnapshot: () => ({ ...team }),
	isActiveTeamContext: (id: string | null, epoch: number) => team.teamId === id && team.epoch === epoch
}));
vi.mock('@openmates/ui/src/stores/userProfile', () => ({ userProfile: profile }));

let ready: typeof import('./ready');
const complete = (detail: object): boolean => h.sync.dispatchEvent(new CustomEvent('phasedSyncComplete', { detail }));

function account(id: string | null, teamId: string | null = null): void {
	profile.set({ user_id: id });
	Object.assign(team, { teamId, epoch: team.epoch + 1 });
}
function switchTeam(teamId: string | null): void {
	Object.assign(team, { teamId, epoch: team.epoch + 1 });
}

/** Follows a wait without leaving a rejection unhandled. */
function follow(currentId: () => string | null): { result: unknown } {
	const seen: { result: unknown } = { result: 'waiting' };
	ready.conversationOnDevice(currentId, ready.rememberSender()).then(
		(id) => (seen.result = id),
		(error: Error) => (seen.result = error.name)
	);
	return seen;
}

beforeEach(async () => {
	vi.useFakeTimers();
	vi.resetModules();
	h.stored.clear();
	profile.set({ user_id: 'anna' });
	Object.assign(team, { teamId: null, epoch: 0 });
	phased.set({ initialSyncCompleted: false });
	ready = await import('./ready');
	ready.watchSync();
});
afterEach(() => vi.useRealTimers());

describe('conversationOnDevice', () => {
	// contract-test: tooling
	it('does not hold up a person without a conversation', async () => {
		const wait = follow(() => null);
		await vi.advanceTimersByTimeAsync(0);
		expect(wait.result).toBeNull();
	});

	// contract-test: tooling
	it('does not hold up a conversation that is on this device', async () => {
		h.stored.add('talk');
		const wait = follow(() => 'talk');
		await vi.advanceTimersByTimeAsync(0);
		expect(wait.result).toBe('talk');
	});

	// contract-test: tooling
	it('waits for a conversation the sync has not brought yet', async () => {
		const wait = follow(() => 'talk');
		await vi.advanceTimersByTimeAsync(12_000);
		expect(wait.result).toBe('waiting');
		h.stored.add('talk');
		await vi.advanceTimersByTimeAsync(300);
		expect(wait.result).toBe('talk');
	});

	// contract-test: tooling
	it('waits for the account, whose conversation is not known before', async () => {
		account(null);
		h.stored.add('talk');
		let known: string | null = null;
		const wait = follow(() => known);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(wait.result).toBe('waiting');
		known = 'talk';
		account('anna');
		await vi.advanceTimersByTimeAsync(300);
		expect(wait.result).toBe('talk');
	});

	// contract-test: tooling
	it('goes on with the chat the server names meanwhile', async () => {
		let id = 'old';
		const wait = follow(() => id);
		await vi.advanceTimersByTimeAsync(1_000);
		id = 'talk';
		h.stored.add('talk');
		await vi.advanceTimersByTimeAsync(300);
		expect(wait.result).toBe('talk');
	});

	// contract-test: tooling
	it('starts anew when the finished sync did not bring the chat, but not before older chats are stored', async () => {
		const wait = follow(() => 'deleted');
		complete({ phase: 'all' });
		await vi.advanceTimersByTimeAsync(ready.LATE_CHATS_MS - 500);
		expect(wait.result).toBe('waiting');
		await vi.advanceTimersByTimeAsync(1_000);
		expect(wait.result).toBeNull();
	});

	// contract-test: tooling
	it('refuses when the app only gave up on the sync: the chat may still exist', async () => {
		const wait = follow(() => 'talk');
		complete({ synthetic: true });
		await vi.advanceTimersByTimeAsync(ready.LIMIT_MS - 1_000);
		expect(wait.result).toBe('waiting');
		await vi.advanceTimersByTimeAsync(1_500);
		expect(wait.result).toBe('NotReadyError');
		// The next tap, after the sync did finish.
		complete({ phase: 'all' });
		const again = follow(() => 'talk');
		await vi.advanceTimersByTimeAsync(ready.LATE_CHATS_MS + 500);
		expect(again.result).toBeNull();
	});

	// contract-test: tooling
	it('never sends the words for another account', async () => {
		const wait = follow(() => 'talk');
		await vi.advanceTimersByTimeAsync(1_000);
		h.stored.add('talk');
		account('jonas');
		await vi.advanceTimersByTimeAsync(300);
		expect(wait.result).toBe('NotReadyError');
	});

	// contract-test: tooling
	it('never sends the words into another team', async () => {
		const wait = follow(() => 'talk');
		await vi.advanceTimersByTimeAsync(1_000);
		h.stored.add('talk');
		switchTeam('kitchen');
		await vi.advanceTimersByTimeAsync(300);
		expect(wait.result).toBe('NotReadyError');
	});
});

describe('rememberSender', () => {
	// contract-test: tooling
	it('holds while nothing changes, and for the account that arrives after opening the page', () => {
		expect(ready.rememberSender()()).toBe(true);
		account(null);
		const same = ready.rememberSender();
		expect(same()).toBe(true);
		account('anna');
		expect(same()).toBe(true);
	});

	// contract-test: tooling
	it('fails for a change that was undone', () => {
		const same = ready.rememberSender();
		switchTeam('kitchen');
		switchTeam(null);
		expect(same()).toBe(false);
	});

	// contract-test: tooling
	it('fails when the arriving account brings another team, or is the second one to arrive', () => {
		account(null);
		const withTeam = ready.rememberSender();
		account('anna', 'kitchen');
		expect(withTeam()).toBe(false);
		account(null);
		const second = ready.rememberSender();
		account('anna');
		account('jonas');
		expect(second()).toBe(false);
	});

	// contract-test: tooling
	it('fails after signing out', () => {
		const same = ready.rememberSender();
		account(null);
		expect(same()).toBe(false);
	});
});
