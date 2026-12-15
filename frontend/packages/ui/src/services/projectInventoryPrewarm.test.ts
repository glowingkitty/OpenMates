// figma-visual-proof: not-required. These tests check Project metadata preparation timing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';

const prepare = vi.fn();
let workspace: string | null = 'w1';
let team = { teamId: null as string | null, epoch: 1 };
vi.mock('../stores/authStore', () => ({ authStore: writable({ isAuthenticated: true }) }));
vi.mock('../stores/teamStore', () => ({ getActiveTeamContextSnapshot: () => team }));
vi.mock('./workspaceQueryCache', () => ({ getWorkspaceCacheIdentity: () => workspace }));
vi.mock('./projectService', () => ({ preparePersonalProjectInventory: (chatId: string) => prepare(chatId) }));
// The Task/Plan prewarm started on the same keystrokes has its own test.
vi.mock('./sendTaskPlanPrewarm', () => ({ composerTaskPlanTyping: vi.fn() }));

import { claimPrewarmedProjectInventory, composerProjectFocusTyping, resetProjectInventoryPrewarm } from './projectInventoryPrewarm';

beforeEach(() => {
	vi.stubEnv('VITE_OPENMATES_RUST_CORE', '1');
	vi.useFakeTimers();
	prepare.mockReset().mockResolvedValue({ revision: 'r' });
	workspace = 'w1';
	team = { teamId: null, epoch: 1 };
	resetProjectInventoryPrewarm();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('Project snapshot prepared while typing', () => {
	// contract-test: supporting surface=gui.web assertions=projects.agentic.warm-edit-pipeline
	it('reads once per refresh window and hands the snapshot to the next send of that chat', async () => {
		composerProjectFocusTyping('c1', true);
		composerProjectFocusTyping('c1', true);
		await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
		expect(await claimPrewarmedProjectInventory('c1')).toEqual({ revision: 'r' });
		expect(claimPrewarmedProjectInventory('c1')).toBeNull();
	});

	// contract-test: supporting surface=gui.web assertions=projects.agentic.warm-edit-pipeline
	it('never hands over a snapshot of another chat, scope or an old read', async () => {
		composerProjectFocusTyping('c1', true);
		expect(claimPrewarmedProjectInventory('c2')).toBeNull();
		composerProjectFocusTyping('c1', true);
		workspace = 'w2';
		expect(claimPrewarmedProjectInventory('c1')).toBeNull();
		workspace = 'w1';
		composerProjectFocusTyping('c1', true);
		vi.advanceTimersByTime(21_000);
		expect(claimPrewarmedProjectInventory('c1')).toBeNull();
	});

	// contract-test: supporting surface=gui.web assertions=projects.agentic.warm-edit-pipeline
	it('reads nothing without a focus, without text, in a team or with the core off', async () => {
		composerProjectFocusTyping(null, true);
		composerProjectFocusTyping('c1', false);
		team = { teamId: 't', epoch: 2 };
		composerProjectFocusTyping('c1', true);
		team = { teamId: null, epoch: 1 };
		vi.stubEnv('VITE_OPENMATES_RUST_CORE', '0');
		composerProjectFocusTyping('c1', true);
		await Promise.resolve();
		expect(prepare).not.toHaveBeenCalled();
		expect(claimPrewarmedProjectInventory('c1')).toBeNull();
	});
});
