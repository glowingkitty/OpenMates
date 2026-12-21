// figma-visual-proof: not-required. Tests cover Project metadata transport and scope.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const scope = { workspace: 'account-a|personal', teamId: null as string | null,
    teamEpoch: 1, authenticated: true };
  return { scope, read: vi.fn(), prepare: vi.fn(), phases: vi.fn(),
    beginPrivacy: vi.fn(), claimPrewarmed: vi.fn(), readTaskPlan: vi.fn(), store: <T>(read: () => T) => ({ subscribe(run: (value: T) => void) {
      run(read()); return () => undefined;
    } }),
  };
});
vi.mock('../../stores/authStore', () => ({ authStore: mocks.store(() => ({ isAuthenticated: mocks.scope.authenticated })) }));
vi.mock('../../stores/teamStore', () => ({ getActiveTeamContextSnapshot: () => ({
  teamId: mocks.scope.teamId, epoch: mocks.scope.teamEpoch,
}) }));
vi.mock('../workspaceQueryCache', () => ({ getWorkspaceCacheIdentity: () => mocks.scope.workspace }));
vi.mock('../projectService', () => ({
  listFreshProjectsForSend: mocks.read, preparePersonalProjectInventory: mocks.prepare,
}));
vi.mock('../projectState/decide', () => ({ PROJECT_RUST_CORE: true }));
vi.mock('../preparedPrivacyForSend', () => ({ beginPersonalPrivacyForFocusedSend: mocks.beginPrivacy }));
vi.mock('../sendPrivacyPrewarm', () => ({ claimPrewarmedReceipt: mocks.claimPrewarmed }));
vi.mock('../sendTaskPlanPrewarm', () => ({ readPersonalTaskPlanContext: mocks.readTaskPlan }));

import { beginFreshProjectRoutingForSend, forgetFreshProjectRoutingForSend, getEarlyPersonalTaskPlanContext,
  reserveFreshProjectRoutingForSend, reservePreparedProjectInventory, takeEarlyProjectPrivacy } from '../earlyProjectRoutingForSend';

function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const input = { chatId: 'first-chat', messageId: 'first-message',
  draftChatId: 'first-chat', recordPhase: mocks.phases };

describe('click-time fresh Project read', () => {
  beforeEach(() => {
    forgetFreshProjectRoutingForSend(input.messageId);
    mocks.scope.workspace = 'account-a|personal';
    mocks.scope.teamId = null;
    mocks.scope.teamEpoch += 1;
    mocks.scope.authenticated = true;
    mocks.read.mockReset();
    mocks.prepare.mockReset();
    mocks.beginPrivacy.mockReset().mockResolvedValue(null);
    mocks.claimPrewarmed.mockReset().mockReturnValue(null);
    mocks.phases.mockReset();
  });

  // contract-test: supporting surface=gui.web assertions=chat-processing-feedback.selection-after-acceptance
  it('starts at click and hands the same result to only the exact message', async () => {
    const fresh = pending<{ projects: unknown[]; mutationVersion: number }>();
    mocks.read.mockReturnValue(fresh.promise);
    beginFreshProjectRoutingForSend(input);
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(mocks.phases).toHaveBeenCalledWith('project_read_begin');
    expect(reserveFreshProjectRoutingForSend('another-chat', input.messageId)).toBeNull();
    expect(reserveFreshProjectRoutingForSend(input.chatId, input.messageId)).toBeNull();
    beginFreshProjectRoutingForSend(input);
    const consumeAfterAck = reserveFreshProjectRoutingForSend(input.chatId, input.messageId);
    forgetFreshProjectRoutingForSend(input.messageId);
    const accepted = consumeAfterAck?.();
    fresh.resolve({ projects: [{ project_id: 'project-1' }], mutationVersion: 4 });
    await expect(accepted).resolves.toEqual({ projects: [{ project_id: 'project-1' }], mutationVersion: 4 });
    expect(reserveFreshProjectRoutingForSend(input.chatId, input.messageId)).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
  it('prepares ordinary Task and Plan context at click for only the exact scoped message', () => {
    const taskPlan = { tasks: Promise.resolve([]), plan: Promise.resolve(null) };
    mocks.read.mockResolvedValue({ projects: [], mutationVersion: 1 });
    mocks.readTaskPlan.mockReturnValue(taskPlan);

    beginFreshProjectRoutingForSend({ ...input, inlineUnfocused: true });

    expect(mocks.readTaskPlan).toHaveBeenCalledWith(input.chatId);
    expect(getEarlyPersonalTaskPlanContext(input.chatId, 'another-message')).toBeUndefined();
    expect(getEarlyPersonalTaskPlanContext('another-chat', input.messageId)).toBeUndefined();
    expect(getEarlyPersonalTaskPlanContext(input.chatId, input.messageId)).toBe(taskPlan);
    mocks.scope.teamEpoch += 1;
    expect(getEarlyPersonalTaskPlanContext(input.chatId, input.messageId)).toBeUndefined();
  });

  // contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
  it('preserves a failed fresh read for the admitted failure path', async () => {
    const fresh = pending<{ projects: unknown[]; mutationVersion: number }>();
    mocks.read.mockReturnValue(fresh.promise);
    beginFreshProjectRoutingForSend(input);
    fresh.reject(new Error('Project discovery failed'));
    await Promise.resolve();
    const accepted = reserveFreshProjectRoutingForSend(input.chatId, input.messageId)?.();
    await expect(accepted).rejects.toThrow('Project discovery failed');
    expect(mocks.phases).toHaveBeenCalledWith('project_read_failed');
  });

  // contract-test: supporting surface=gui.web assertions=message-input.send.ownership
  it.each(['account', 'team', 'team epoch', 'logout'])('drops results after %s changes', async (changed) => {
    mocks.read.mockResolvedValue({ projects: [], mutationVersion: 1 });
    beginFreshProjectRoutingForSend(input);
    const consumeAfterAck = reserveFreshProjectRoutingForSend(input.chatId, input.messageId);
    if (changed === 'account') mocks.scope.workspace = 'account-b|personal';
    if (changed === 'team') mocks.scope.teamId = 'team-b';
    if (changed === 'team epoch') mocks.scope.teamEpoch += 1;
    if (changed === 'logout') mocks.scope.authenticated = false;
    expect(consumeAfterAck?.()).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=message-input.send.ownership
  it('records a content-free scope reason when a click cannot start discovery', () => {
    mocks.scope.workspace = '';
    beginFreshProjectRoutingForSend(input);
    expect(mocks.phases).toHaveBeenCalledWith('project_read_gate_scope_unavailable');
    expect(mocks.read).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=message-input.send.ownership
  it('drops cancelled sends and rejects a changed draft/chat identity', () => {
    mocks.read.mockResolvedValue({ projects: [], mutationVersion: 1 });
    beginFreshProjectRoutingForSend(input);
    forgetFreshProjectRoutingForSend(input.messageId);
    expect(reserveFreshProjectRoutingForSend(input.chatId, input.messageId)).toBeNull();
    beginFreshProjectRoutingForSend({ ...input, draftChatId: 'other-draft' });
    expect(mocks.phases).toHaveBeenCalledWith('project_read_gate_draft_mismatch');
    expect(mocks.read).toHaveBeenCalledOnce();
    expect(reserveFreshProjectRoutingForSend(input.chatId, input.messageId)).toBeNull();
  });
  // contract-test: supporting surface=gui.web assertions=projects.memories.active-access
  it('hands privacy only to the same exact message and leaves inventory available', async () => {
    const receipt = { turnId: 'private-turn' };
    mocks.beginPrivacy.mockResolvedValue(receipt);
    mocks.prepare.mockResolvedValue({ revision: 'r1' });
    beginFreshProjectRoutingForSend({ ...input, focused: true });
    expect(takeEarlyProjectPrivacy('another-chat', input.messageId)).toBeUndefined();
    expect(takeEarlyProjectPrivacy(input.chatId, 'older-message')).toBeUndefined();
    await expect(takeEarlyProjectPrivacy(input.chatId, input.messageId)).resolves.toBe(receipt);
    expect(takeEarlyProjectPrivacy(input.chatId, input.messageId)).toBeUndefined();
    expect(reservePreparedProjectInventory(input.chatId, input.messageId)?.readyRevision()).toBe('r1');

    beginFreshProjectRoutingForSend({ ...input, focused: true });
    mocks.scope.teamEpoch += 1;
    expect(takeEarlyProjectPrivacy(input.chatId, input.messageId)).toBeUndefined();
    expect(reservePreparedProjectInventory(input.chatId, input.messageId)?.take()).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=projects.memories.active-access
  it('hands the receipt requested while typing to the send instead of requesting another', async () => {
    const receipt = { turnId: 'typed-turn' };
    mocks.claimPrewarmed.mockReturnValue(Promise.resolve(receipt));
    mocks.prepare.mockResolvedValue({ revision: 'r1' });
    beginFreshProjectRoutingForSend({ ...input, focused: true });
    expect(mocks.claimPrewarmed).toHaveBeenCalledOnce();
    expect(mocks.beginPrivacy).not.toHaveBeenCalled();
    expect(mocks.phases).toHaveBeenCalledWith('project_privacy_prepare_prewarmed');
    await expect(takeEarlyProjectPrivacy(input.chatId, input.messageId)).resolves.toBe(receipt);
    expect(mocks.phases).toHaveBeenCalledWith('project_privacy_prepare_ready');

    // Without a typed receipt the click starts the one-use check as before.
    mocks.claimPrewarmed.mockReturnValue(null);
    beginFreshProjectRoutingForSend({ ...input, focused: true });
    await expect(takeEarlyProjectPrivacy(input.chatId, input.messageId)).resolves.toBeNull();
    expect(mocks.beginPrivacy).toHaveBeenCalledOnce();
  });

  // contract-test: supporting surface=gui.web assertions=projects.memories.active-access
  it('reserves one prepared inventory for the exact focused Personal send', async () => {
    const prepared = { focus: { activation_id: 'activation' }, revision: 'fresh' };
    mocks.prepare.mockResolvedValue(prepared);
    beginFreshProjectRoutingForSend({ ...input, focused: true });
    const take = reservePreparedProjectInventory(input.chatId, input.messageId);
    await Promise.resolve();
    expect(mocks.prepare).toHaveBeenCalledWith(input.chatId);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(take?.readyRevision()).toBe(prepared.revision);
    expect(take?.take()).toBe(prepared);
    expect(take?.take()).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=message-input.send.ownership
  it('falls back immediately when the snapshot is pending or the scope changed', async () => {
    const read = pending<object>();
    mocks.prepare.mockReturnValue(read.promise);
    beginFreshProjectRoutingForSend({ ...input, focused: true });
    const take = reservePreparedProjectInventory(input.chatId, input.messageId);
    expect(take?.take()).toBeNull();
    beginFreshProjectRoutingForSend({ ...input, focused: true });
    const takeAfterScopeChange = reservePreparedProjectInventory(input.chatId, input.messageId);
    read.resolve({});
    await Promise.resolve();
    mocks.scope.teamEpoch += 1;
    expect(takeAfterScopeChange?.readyRevision()).toBeUndefined();
    expect(takeAfterScopeChange?.take()).toBeNull();
  });

});
