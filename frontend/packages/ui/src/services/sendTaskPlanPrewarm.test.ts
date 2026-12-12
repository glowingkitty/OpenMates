// figma-visual-proof: not-required (timing only: Task/Plan reads move to typing, nothing visible changes)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';

const tasks = vi.fn();
const plan = vi.fn();
let workspace: string | null = 'w1';
let team = { teamId: null as string | null, epoch: 1 };
vi.mock('../stores/authStore', () => ({ authStore: writable({ isAuthenticated: true }) }));
vi.mock('../stores/teamStore', () => ({ getActiveTeamContextSnapshot: () => team }));
vi.mock('./workspaceQueryCache', () => ({ getWorkspaceCacheIdentity: () => workspace }));
vi.mock('./relatedTaskContext', () => ({
	collectRelatedTaskSnapshots: (teamId: string | null, chatId: string) => tasks(teamId, chatId),
}));
vi.mock('./acceptedPlanContext', () => ({
	collectAcceptedPlanContext: (input: { chatId: string; teamId: string | null }) => plan(input),
}));

import { claimPrewarmedTaskPlanContext, composerTaskPlanTyping, resetTaskPlanPrewarm } from './sendTaskPlanPrewarm';

beforeEach(() => {
	vi.stubEnv('VITE_OPENMATES_RUST_CORE', '1');
	vi.useFakeTimers();
	tasks.mockReset().mockResolvedValue([{ task_id: 't1' }]);
	plan.mockReset().mockResolvedValue({ plan_id: 'p1' });
	workspace = 'w1';
	team = { teamId: null, epoch: 1 };
	resetTaskPlanPrewarm();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('Task and Plan context prepared while typing', () => {
	// contract-test: supporting surface=gui.web assertions=projects.agentic.warm-edit-pipeline
	it('reads once per refresh window, Personal scope only, and hands it to the next send of that chat', async () => {
		composerTaskPlanTyping('c1', true);
		composerTaskPlanTyping('c1', true);
		const claimed = claimPrewarmedTaskPlanContext('c1');
		expect(claimed).not.toBeNull();
		expect(await claimed!.tasks).toEqual([{ task_id: 't1' }]);
		expect(await claimed!.plan).toEqual({ plan_id: 'p1' });
		expect(tasks).toHaveBeenCalledTimes(1);
		expect(tasks).toHaveBeenCalledWith(null, 'c1');
		expect(plan).toHaveBeenCalledWith({ chatId: 'c1', teamId: null });
		expect(claimPrewarmedTaskPlanContext('c1')).toBeNull();
	});

	// contract-test: supporting surface=gui.web assertions=projects.agentic.warm-edit-pipeline
	it('never hands over context of another chat, scope or an old read', () => {
		composerTaskPlanTyping('c1', true);
		expect(claimPrewarmedTaskPlanContext('c2')).toBeNull();
		composerTaskPlanTyping('c1', true);
		workspace = 'w2';
		expect(claimPrewarmedTaskPlanContext('c1')).toBeNull();
		workspace = 'w1';
		composerTaskPlanTyping('c1', true);
		team = { teamId: null, epoch: 2 };
		expect(claimPrewarmedTaskPlanContext('c1')).toBeNull();
		team = { teamId: null, epoch: 1 };
		composerTaskPlanTyping('c1', true);
		vi.advanceTimersByTime(21_000);
		expect(claimPrewarmedTaskPlanContext('c1')).toBeNull();
	});

	// contract-test: supporting surface=gui.web assertions=projects.agentic.warm-edit-pipeline
	it('does not keep a failed read, so the send reads again', async () => {
		vi.useRealTimers();
		tasks.mockRejectedValue(new Error('offline'));
		composerTaskPlanTyping('c1', true);
		// Let the module import and the rejected read settle.
		for (let tick = 0; tick < 5; tick++) await new Promise(resolve => setTimeout(resolve, 0));
		expect(tasks).toHaveBeenCalled();
		expect(claimPrewarmedTaskPlanContext('c1')).toBeNull();
	});

	// contract-test: supporting surface=gui.web assertions=projects.agentic.warm-edit-pipeline
	it('reads nothing without a focus, without text, in a team or with the core off', async () => {
		composerTaskPlanTyping(null, true);
		composerTaskPlanTyping('c1', false);
		team = { teamId: 't', epoch: 2 };
		composerTaskPlanTyping('c1', true);
		team = { teamId: null, epoch: 1 };
		vi.stubEnv('VITE_OPENMATES_RUST_CORE', '0');
		composerTaskPlanTyping('c1', true);
		await Promise.resolve();
		expect(tasks).not.toHaveBeenCalled();
		expect(plan).not.toHaveBeenCalled();
		expect(claimPrewarmedTaskPlanContext('c1')).toBeNull();
	});
});
