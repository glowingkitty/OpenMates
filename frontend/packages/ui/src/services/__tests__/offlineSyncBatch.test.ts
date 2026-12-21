import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { activeTeamContext } from "../../stores/teamStore";
import { userProfile } from "../../stores/userProfile";
import { notificationStore } from "../../stores/notificationStore";
import { websocketStatus } from "../../stores/websocketStatusStore";
import { beginOfflineSyncBatch, cancelOfflineSyncBatch, consumeOfflineSyncBatch, finishOfflineSyncBatch, showOfflineSyncProgress } from "../offlineSyncBatch";

describe("offline draft sync batch acknowledgements", () => {
  beforeEach(() => {
    userProfile.update((profile) => ({ ...profile, user_id: "member-1" }));
    activeTeamContext.set({ team: null, teamId: "team-1", epoch: 1 });
  });

  afterEach(() => {
    websocketStatus.setStatus("disconnected");
    notificationStore.clearAllNotifications();
    vi.useRealTimers();
  });

  // contract-test: direct surface=gui.web assertions=chats.offline-outbox.ordered-replay
  it("keeps progress until queued rows commit, and hides progress for a quick receipt", () => {
    vi.useFakeTimers();
    websocketStatus.setStatus("connected");
    const message = "Syncing your saved draft changes…";
    const quick = beginOfflineSyncBatch(["quick"])!;
    showOfflineSyncProgress(quick, message, vi.fn());
    finishOfflineSyncBatch(quick);
    vi.advanceTimersByTime(750);
    expect(get(notificationStore).notifications).toHaveLength(0);

    const slow = beginOfflineSyncBatch(["slow"])!;
    showOfflineSyncProgress(slow, message, vi.fn());
    vi.advanceTimersByTime(750);
    expect(get(notificationStore).notifications).toEqual([expect.objectContaining({ message })]);
    expect(consumeOfflineSyncBatch(slow, ["slow"], { processed: 1, errors: 0, conflicts: 0 }, true)).not.toBeNull();
    expect(get(notificationStore).notifications).toHaveLength(1);
    finishOfflineSyncBatch(slow);
    vi.runOnlyPendingTimers();
    expect(get(notificationStore).notifications).toHaveLength(0);
  });

  // contract-test: direct surface=gui.web assertions=chats.offline-outbox.ordered-replay
  it("surfaces a missing receipt without resending and clears progress at disconnect", () => {
    vi.useFakeTimers();
    websocketStatus.setStatus("connected");
    const reconnect = vi.fn();
    const old = beginOfflineSyncBatch(["pending"])!;
    showOfflineSyncProgress(old, "Syncing your saved draft changes…", reconnect);
    vi.advanceTimersByTime(21_000);
    const [notice] = get(notificationStore).notifications;
    expect(notice.message).toMatch(/still on this device/);
    expect(beginOfflineSyncBatch(["pending"])).toBeNull();
    expect(reconnect).not.toHaveBeenCalled();
    notice.onAction?.();
    expect(reconnect).toHaveBeenCalledOnce();

    websocketStatus.setStatus("disconnected");
    vi.runOnlyPendingTimers();
    expect(get(notificationStore).notifications).toHaveLength(0);
    websocketStatus.setStatus("connected");
    const fresh = beginOfflineSyncBatch(["pending"])!;
    expect(fresh).not.toBe(old);
    expect(consumeOfflineSyncBatch(old, ["pending"])).toBeNull();
    expect(consumeOfflineSyncBatch(fresh, ["pending"])).toEqual(["pending"]);
    cancelOfflineSyncBatch(fresh);
  });

  // contract-test: direct surface=gui.web assertions=drafts.sync.version-authoritative
  it("reserves acknowledged rows through cleanup and schedules newer edits afterwards", () => {
    const original = beginOfflineSyncBatch(["original"]);
    expect(consumeOfflineSyncBatch(original!, ["original"], { processed: 1, errors: 0, conflicts: 0 }, true))
      .toEqual({ successfulIds: ["original"], retiredConflictIds: [] });
    expect(consumeOfflineSyncBatch(original!, ["original"])).toBeNull();
    expect(beginOfflineSyncBatch(["original", "newer"])).toBeNull();
    expect(finishOfflineSyncBatch(original!)).toBe(true);
    const next = beginOfflineSyncBatch(["newer"]);
    expect(next).not.toBeNull();
    expect(consumeOfflineSyncBatch(next!, ["newer"])).toEqual(["newer"]);
  });

  // contract-test: direct surface=gui.web assertions=drafts.sync.version-authoritative
  it("keeps a slow receipt bound instead of resubmitting accepted rows after ten seconds", () => {
    const time = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      const original = beginOfflineSyncBatch(["accepted-but-slow"]);
      time.mockReturnValue(12000);
      expect(beginOfflineSyncBatch(["accepted-but-slow", "newer-local-edit"])).toBeNull();
      expect(consumeOfflineSyncBatch(original!, ["accepted-but-slow"])).toEqual(["accepted-but-slow"]);
      const next = beginOfflineSyncBatch(["newer-local-edit"]);
      expect(next).not.toBeNull();
      expect(consumeOfflineSyncBatch(next!, ["newer-local-edit"])).toEqual(["newer-local-edit"]);
    } finally { time.mockRestore(); }
  });

  // contract-test: supporting surface=gui.web assertions=teams.context.full-switch-local,drafts.sync.version-authoritative
  it("removes only successful submitted changes and ignores old workspace receipts", () => {
    const first = beginOfflineSyncBatch(["team-draft", "team-delete"]);
    expect(first).toBeTruthy();
    expect(consumeOfflineSyncBatch(first!, ["team-draft", "unsent-personal"])).toEqual(["team-draft"]);

    const second = beginOfflineSyncBatch(["team-delete"]);
    activeTeamContext.set({ team: null, teamId: "team-2", epoch: 2 });
    expect(consumeOfflineSyncBatch(second!, ["team-delete"])).toBeNull();

    const third = beginOfflineSyncBatch(["other-team-draft"]);
    expect(consumeOfflineSyncBatch(second!, ["team-delete"])).toBeNull();
    expect(consumeOfflineSyncBatch(third!, ["other-team-draft"])).toEqual(["other-team-draft"]);
    expect(get(activeTeamContext).teamId).toBe("team-2");
  });

  // contract-test: supporting surface=gui.web assertions=teams.context.full-switch-local,drafts.sync.version-authoritative
  it("does not acknowledge a prior account's queued draft after account change", () => {
    const oldBatch = beginOfflineSyncBatch(["old-account-draft"]);
    userProfile.update((profile) => ({ ...profile, user_id: "member-2" }));
    expect(consumeOfflineSyncBatch(oldBatch!, ["old-account-draft"])).toBeNull();
  });

  // contract-test: direct surface=gui.web assertions=drafts.sync.version-authoritative
  it("retires the sole opted-in stale delete when every other row succeeds", () => {
    const id = beginOfflineSyncBatch(["accepted-draft", "deferred-delete"], ["deferred-delete"]);
    expect(consumeOfflineSyncBatch(id!, ["accepted-draft"], {
      processed: 1, errors: 0, conflicts: 1,
    })).toEqual({ successfulIds: ["accepted-draft"], retiredConflictIds: ["deferred-delete"] });

    const single = beginOfflineSyncBatch(["deferred-delete"], ["deferred-delete"]);
    expect(consumeOfflineSyncBatch(single!, [], {
      processed: 0, errors: 0, conflicts: 1,
    })).toEqual({ successfulIds: [], retiredConflictIds: ["deferred-delete"] });
  });

  // contract-test: direct surface=gui.web assertions=drafts.sync.version-authoritative,teams.context.full-switch-local
  it("keeps ambiguous, ordinary, unknown and stale-scope conflicts queued", () => {
    const cases = [
      { ids: ["ordinary-title", "deferred-delete"], opt: ["deferred-delete"],
        successes: ["ordinary-title"], counts: { processed: 1, errors: 1, conflicts: 1 } },
      { ids: ["ordinary-title", "deferred-delete"], opt: ["deferred-delete"],
        successes: [], counts: { processed: 0, errors: 0, conflicts: 1 } },
      { ids: ["ordinary-title", "deferred-delete"], opt: ["deferred-delete"],
        successes: ["ordinary-title", "outsider"], counts: { processed: 1, errors: 0, conflicts: 1 } },
      { ids: ["ordinary-title", "deferred-delete"], opt: ["deferred-delete"],
        successes: ["ordinary-title", "ordinary-title"], counts: { processed: 1, errors: 0, conflicts: 1 } },
      { ids: ["ordinary-title"], opt: ["deferred-delete"],
        successes: [], counts: { processed: 0, errors: 0, conflicts: 1 } },
    ];
    for (const sample of cases) {
      const id = beginOfflineSyncBatch(sample.ids, sample.opt);
      expect(consumeOfflineSyncBatch(id!, sample.successes, sample.counts)?.retiredConflictIds).toEqual([]);
    }

    const accountBatch = beginOfflineSyncBatch(["deferred-delete"], ["deferred-delete"]);
    userProfile.update((profile) => ({ ...profile, user_id: "member-2" }));
    expect(consumeOfflineSyncBatch(accountBatch!, [], {
      processed: 0, errors: 0, conflicts: 1,
    })).toBeNull();
    userProfile.update((profile) => ({ ...profile, user_id: "member-1" }));
    const teamBatch = beginOfflineSyncBatch(["deferred-delete"], ["deferred-delete"]);
    activeTeamContext.set({ team: null, teamId: "team-1", epoch: 2 });
    expect(consumeOfflineSyncBatch(teamBatch!, [], {
      processed: 0, errors: 0, conflicts: 1,
    })).toBeNull();

    const freshBatch = beginOfflineSyncBatch(["deferred-delete"], ["deferred-delete"]);
    expect(consumeOfflineSyncBatch("stale-batch", [], {
      processed: 0, errors: 0, conflicts: 1,
    })).toBeNull();
    expect(consumeOfflineSyncBatch(freshBatch!, [], {
      processed: 0, errors: 0, conflicts: 1,
    })?.retiredConflictIds).toEqual(["deferred-delete"]);
  });
});
