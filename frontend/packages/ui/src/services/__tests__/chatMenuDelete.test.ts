// contract-test-file: tooling
import { beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ pendingAtDelete: "", deleteChat: vi.fn(), send: vi.fn() }));
vi.mock("../../stores/userProfile", async () => {
  const { writable } = await import("svelte/store");
  return { userProfile: writable({ user_id: "anna" }) };
});
vi.mock("../db", () => ({ chatDB: { getChatDescendantIds: async () => ["thread"], deleteChat: h.deleteChat } }));
vi.mock("../chatSyncService", () => ({ chatSyncService: { dispatchEvent: vi.fn(), sendDeleteChat: h.send } }));

import { runChatMenuAction } from "../chatMenuActionService";
import { getPendingChatDeletions } from "../pendingChatDeletions";
import type { Chat } from "../../types/chat";

beforeEach(() => {
  localStorage.clear();
  h.send.mockReset().mockResolvedValue(undefined);
  h.deleteChat.mockReset().mockImplementation(async (id: string) => {
    expect(getPendingChatDeletions(), "noted before it leaves the device").toContain(id);
  });
});

it("a deletion is noted before the chat leaves the device, so a reload cannot lose it", async () => {
  // The page goes away while the request is prepared: it never comes back.
  h.send.mockReturnValue(new Promise(() => {}));
  void runChatMenuAction("delete", { chat_id: "chat" } as Chat);
  await vi.waitFor(() => expect(h.send).toHaveBeenCalledWith("chat"));
  expect(getPendingChatDeletions()).toEqual(["chat", "thread"]);
});

it("without a connection both the chat and its threads wait for the next one", async () => {
  h.send.mockRejectedValue(new Error("offline"));
  expect(await runChatMenuAction("delete", { chat_id: "chat" } as Chat)).toEqual({ removedChatIds: ["chat", "thread"] });
  expect(getPendingChatDeletions()).toEqual(["chat", "thread"]);
});
