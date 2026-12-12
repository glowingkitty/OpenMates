// figma-visual-proof: not-required. This service prepares Project metadata for transport.
/**
 * Step 3 of the Project edit latency plan (docs/proposals/project-edit-latency.md):
 * while the user types in a chat with an active Project focus, read the same
 * Personal Project snapshot the click-time send preparation reads
 * (`preparePersonalProjectInventory`), so it is ready when Send is pressed and
 * the turn's details can travel inside its admission frame.
 *
 * Nothing here grants authority: the snapshot is the browser's own decrypted
 * metadata, its revision is offered with the turn, and the server stores
 * details built from it only when admission confirms that exact revision and
 * activation. An old or foreign snapshot is simply not claimed. Flag-on builds only.
 */
import { get } from 'svelte/store';
import { authStore } from '../stores/authStore';
import { getActiveTeamContextSnapshot } from '../stores/teamStore';
import { getWorkspaceCacheIdentity } from './workspaceQueryCache';
import type { PreparedPersonalProjectInventory } from './projectService';
import { composerTaskPlanTyping } from './sendTaskPlanPrewarm';

/** A snapshot older than this is read again on the next keystroke. */
const REFRESH_AFTER_MS = 15_000;
/** A snapshot older than this is never handed to a send. */
const CLAIM_WITHIN_MS = 20_000;

interface Slot {
	chatId: string;
	workspace: string;
	teamEpoch: number;
	startedAt: number;
	promise: Promise<PreparedPersonalProjectInventory | null>;
}

let slot: Slot | null = null;
const enabled = () => import.meta.env.VITE_OPENMATES_RUST_CORE === '1';

function scope(): { workspace: string; teamEpoch: number } | null {
	const workspace = getWorkspaceCacheIdentity();
	const team = getActiveTeamContextSnapshot();
	return workspace && get(authStore).isAuthenticated && !team.teamId
		? { workspace, teamEpoch: team.epoch } : null;
}

function matches(current: Slot | null, chatId: string, now: number, maxAgeMs: number): current is Slot {
	const owner = scope();
	return !!current && !!owner && current.chatId === chatId && current.workspace === owner.workspace
		&& current.teamEpoch === owner.teamEpoch && now - current.startedAt < maxAgeMs;
}

/**
 * The composer text changed. `focusedChatId` is the chat when it has an active
 * Project focus (else null); empty text or no focus drops the snapshot.
 */
export function composerProjectFocusTyping(focusedChatId: string | null, hasText: boolean): void {
	if (!enabled()) return;
	// The turn's Task and Plan context is readied on the same keystrokes.
	composerTaskPlanTyping(focusedChatId, hasText);
	if (!focusedChatId || !hasText) { slot = null; return; }
	const now = Date.now();
	if (matches(slot, focusedChatId, now, REFRESH_AFTER_MS)) return;
	const owner = scope();
	if (!owner) { slot = null; return; }
	const promise = import('./projectService')
		.then(({ preparePersonalProjectInventory }) => preparePersonalProjectInventory(focusedChatId))
		.catch(() => null);
	slot = { chatId: focusedChatId, ...owner, startedAt: now, promise };
}

/** One-use: the snapshot read while typing in this chat, if recent and still in scope. */
export function claimPrewarmedProjectInventory(chatId: string): Promise<PreparedPersonalProjectInventory | null> | null {
	const current = slot;
	slot = null;
	return matches(current, chatId, Date.now(), CLAIM_WITHIN_MS) ? current.promise : null;
}

/** Test hook: forget the snapshot. */
export function resetProjectInventoryPrewarm(): void {
	slot = null;
}
