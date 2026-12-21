// figma-visual-proof: not-required (timing only: Task/Plan reads move to typing, nothing visible changes)
/**
 * Step 3 of the Project edit latency plan (docs/proposals/project-edit-latency.md):
 * while the user types in a chat with an active Project focus, read the related
 * Task snapshots and the accepted Plan context that the turn's `details`
 * context carries, so Send does not wait for those REST reads.
 *
 * Nothing here grants authority. The server joins each Task snapshot to fresh
 * Task metadata by exact version (`fetch_related_task_candidates`) and accepts a
 * Plan reference only at its current durable version and approved revision
 * (`validate_accepted_plan_context`); a snapshot that changed after it was read
 * is dropped there, never used. An old or foreign snapshot is simply not
 * claimed and the send reads fresh. Flag-on builds only.
 */
import { get } from 'svelte/store';
import { authStore } from '../stores/authStore';
import { getActiveTeamContextSnapshot } from '../stores/teamStore';
import { getWorkspaceCacheIdentity } from './workspaceQueryCache';
import type { RelatedTaskSnapshot } from './relatedTaskContext';
import type { AcceptedPlanContext } from './acceptedPlanContext';

/** A snapshot older than this is read again on the next keystroke. */
const REFRESH_AFTER_MS = 15_000;
/** A snapshot older than this is never handed to a send. */
const CLAIM_WITHIN_MS = 20_000;

export interface PreparedTaskPlanContext {
	tasks: Promise<RelatedTaskSnapshot[]>;
	plan: Promise<AcceptedPlanContext | null>;
}

/** Read account-scoped metadata whose referenced versions the server checks. */
export function readPersonalTaskPlanContext(chatId: string): PreparedTaskPlanContext {
	return {
		tasks: import('./relatedTaskContext')
			.then(({ collectRelatedTaskSnapshots }) => collectRelatedTaskSnapshots(null, chatId)),
		plan: import('./acceptedPlanContext')
			.then(({ collectAcceptedPlanContext }) => collectAcceptedPlanContext({ chatId, teamId: null })),
	};
}

interface Slot extends PreparedTaskPlanContext {
	chatId: string;
	workspace: string;
	teamEpoch: number;
	startedAt: number;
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
export function composerTaskPlanTyping(focusedChatId: string | null, hasText: boolean): void {
	if (!enabled()) return;
	if (!focusedChatId || !hasText) { slot = null; return; }
	const now = Date.now();
	if (matches(slot, focusedChatId, now, REFRESH_AFTER_MS)) return;
	const owner = scope();
	if (!owner) { slot = null; return; }
	const { tasks, plan } = readPersonalTaskPlanContext(focusedChatId);
	// A failed read is not claimed: the send reads again and sees its error.
	void tasks.catch(() => { if (slot?.tasks === tasks) slot = null; });
	void plan.catch(() => { if (slot?.plan === plan) slot = null; });
	slot = { chatId: focusedChatId, ...owner, startedAt: now, tasks, plan };
}

/** One-use: the Task and Plan context read while typing in this chat, if recent and still in scope. */
export function claimPrewarmedTaskPlanContext(chatId: string): PreparedTaskPlanContext | null {
	const current = slot;
	slot = null;
	return matches(current, chatId, Date.now(), CLAIM_WITHIN_MS) ? { tasks: current.tasks, plan: current.plan } : null;
}

/** Test hook: forget the snapshot. */
export function resetTaskPlanPrewarm(): void {
	slot = null;
}
