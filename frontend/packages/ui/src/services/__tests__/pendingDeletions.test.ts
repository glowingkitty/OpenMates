// contract-test-file: tooling
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import { createHash } from "node:crypto";

const h = vi.hoisted(() => ({ connected: true, flush: vi.fn(), warning: vi.fn() }));
vi.mock("../../stores/userProfile", async () => {
  const { writable: store } = await import("svelte/store");
  return { userProfile: store({ user_id: "anna" as string | null }) };
});
// The test setup has no digest of its own.
vi.mock("../../message_parsing/utils", () => ({
  computeSHA256: async (value: string) => createHash("sha256").update(value).digest("hex"),
}));
vi.mock("../../i18n/translations", () => ({ text: writable((key: string) => key) }));
vi.mock("../../stores/notificationStore", () => ({ notificationStore: { warning: h.warning } }));
vi.mock("../websocketService", () => ({ webSocketService: { isConnected: () => h.connected } }));
vi.mock("../chatSyncService", () => ({ chatSyncService: { flushPendingChatDeletions: h.flush } }));

import { userProfile } from "../../stores/userProfile";
import { withoutDeletedMessages } from "../deletedMessages";
import { finishDeletionsBeforeSignOut } from "../deletionsBeforeSignOut";
import * as notes from "../pendingChatDeletions";

const signIn = (user_id: string | null) => (userProfile as unknown as ReturnType<typeof writable>).set({ user_id });
const open = () => [notes.getPendingChatDeletions(), notes.getPendingMessageDeletions().map((entry) => entry.message_id)];

beforeEach(() => {
  localStorage.clear();
  signIn("anna");
  h.connected = true;
  h.flush.mockReset().mockResolvedValue(undefined);
  h.warning.mockReset();
});

describe("deletions the server has not confirmed", () => {
  it("a message stays noted with its embeds until it is confirmed, and is not stored again", () => {
    notes.addPendingMessageDeletion("chat", "m1", ["e1"]);
    notes.addPendingMessageDeletion("chat", "m1");
    expect(notes.getPendingMessageDeletions()).toEqual([{ chat_id: "chat", message_id: "m1", embed_ids: ["e1"] }]);
    notes.removePendingMessageDeletion("m1");
    expect(notes.hasPendingDeletions()).toBe(false);
    expect(withoutDeletedMessages([{ message_id: "m1" }, { message_id: "m2" }])).toEqual([{ message_id: "m2" }]);
  });

  it("come back for the same account after signing out, never for another one", async () => {
    notes.addPendingChatDeletion("chat-1");
    notes.addPendingMessageDeletion("chat-2", "m1", ["e1"]);
    signIn(null);
    await notes.clearAllPendingChatDeletions();
    expect(open()).toEqual([[], []]);
    // Ids only: no title, no text, not even whose they are.
    const left = localStorage.getItem("openmates_pending_deletions_set_aside") ?? "";
    expect(localStorage.length).toBe(1);
    expect(Object.values(JSON.parse(left))).toEqual([
      { at: expect.any(Number), chats: ["chat-1"], messages: [{ chat_id: "chat-2", message_id: "m1", embed_ids: ["e1"] }] },
    ]);
    expect(left).not.toContain("anna");

    signIn("ben");
    await notes.restorePendingDeletions();
    expect(open()).toEqual([[], []]);

    signIn("anna");
    await notes.restorePendingDeletions();
    expect(open()).toEqual([["chat-1"], ["m1"]]);
    expect(notes.getPendingMessageDeletions()[0].embed_ids).toEqual(["e1"]);
  });

  it("keep their owner when another account signs in without a sign-out before", async () => {
    notes.addPendingChatDeletion("chat-1");
    notes.addPendingMessageDeletion("chat-2", "m1", ["e1"]);
    signIn("ben");
    await notes.restorePendingDeletions();
    expect(open()).toEqual([[], []]);
    expect(Object.values(localStorage).join()).not.toContain("anna");

    signIn("anna");
    await notes.restorePendingDeletions();
    expect(open()).toEqual([["chat-1"], ["m1"]]);

    // The other one deletes something before the app has looked for old notes.
    signIn("ben");
    notes.addPendingChatDeletion("chat-of-ben");
    expect(open()).toEqual([["chat-of-ben"], []]);
    await notes.clearAllPendingChatDeletions();
    expect(Object.keys(localStorage)).toEqual(["openmates_pending_deletions_set_aside"]);
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/anna|id:/);
    signIn("anna");
    await notes.restorePendingDeletions();
    expect(open()).toEqual([["chat-1"], ["m1"]]);
  });

  it("are not noted for a guest", () => {
    signIn(null);
    notes.addPendingChatDeletion("chat");
    notes.addPendingMessageDeletion("chat", "m1");
    expect(localStorage.length).toBe(0);
  });

  it("survive the sign-in form, are given up after 30 days and go with a deleted account", async () => {
    const day = 24 * 60 * 60 * 1000;
    const left = () => localStorage.length;
    notes.addPendingChatDeletion("chat-1");
    await notes.clearAllPendingChatDeletions();
    localStorage.setItem("something else", "1");
    notes.clearLocalStorageForSignIn();
    expect(left()).toBe(1);
    notes.giveUpOldDeletions(Date.now() + 29 * day);
    expect(left()).toBe(1);
    notes.giveUpOldDeletions(Date.now() + 31 * day);
    expect(left()).toBe(0);

    notes.addPendingChatDeletion("chat-2");
    notes.addPendingMessageDeletion("chat-3", "m1");
    localStorage.setItem(notes.MESSAGE_DELETIONS_CURSOR_KEY, "hash|1");
    notes.forgetOpenDeletions();
    await notes.clearAllPendingChatDeletions();
    expect(left()).toBe(0);
  });

  it("are taken back only when the server says this account may not delete there", () => {
    notes.addPendingChatDeletion("chat");
    notes.addPendingMessageDeletion("team", "m1");
    for (const message of ["Unable to verify chat permissions. Please try again.", "Failed to process delete request for chat chat"]) {
      notes.takeBackRefusedDeletion({ message, chat_id: "chat" });
      notes.takeBackRefusedDeletion({ message, chat_id: "team" });
    }
    expect(open()).toEqual([["chat"], ["m1"]]);
    notes.takeBackRefusedDeletion({ message: "You do not have permission to delete this chat.", chat_id: "chat" });
    notes.takeBackRefusedDeletion({ message: "You do not have permission to delete messages in this chat.", chat_id: "team" });
    expect(open()).toEqual([[], []]);
    expect(withoutDeletedMessages([{ message_id: "m1" }])).toHaveLength(1);
  });

  it("signing out sends them first and waits for the server", async () => {
    notes.addPendingChatDeletion("chat");
    h.flush.mockImplementation(async () => void setTimeout(() => notes.removePendingChatDeletion("chat"), 80));
    await finishDeletionsBeforeSignOut();
    expect(notes.hasPendingDeletions()).toBe(false);
    expect(h.warning).not.toHaveBeenCalled();
  });

  it("signing out without a connection says so and keeps them", async () => {
    notes.addPendingChatDeletion("chat");
    h.connected = false;
    await finishDeletionsBeforeSignOut();
    expect(h.flush).not.toHaveBeenCalled();
    expect(h.warning).toHaveBeenCalledWith("notifications.deletion_not_sent", 10_000);
    expect(open()).toEqual([["chat"], []]);
  });
});
