import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../db", () => ({ chatDB: { updateMessageStatus: saved } }));

import type { Chat, Message } from "../../types/chat";
import { incognitoChatService } from "../incognitoChatService";
import { isIncognitoResend, resendWaitingIncognito, setMessageStatus } from "../incognitoPending";
import { holdMessageInPreparation, releaseAllMessagesInPreparation } from "../messagesInPreparation";

const row = (message_id: string, status: string, role = "user", chat_id = "c1") =>
  ({ chat_id, message_id, role, status, created_at: 1, content: `words of ${message_id}` }) as Message;
const statuses = async () =>
  (await incognitoChatService.getMessagesForChat("c1")).map((one) => `${one.message_id} ${one.status}`);

describe("Incognito questions asked without a connection", () => {
  const send = vi.fn<(message: Message) => Promise<void>>();
  const tell = vi.fn();
  let online = true;
  const host = { connected: () => online, send, tell };

  beforeEach(async () => {
    vi.clearAllMocks();
    send.mockReset().mockResolvedValue(undefined);
    online = true;
    await incognitoChatService.storeChat({ chat_id: "c1", is_incognito: true, created_at: 1, updated_at: 1 } as Chat);
  });
  afterEach(async () => {
    releaseAllMessagesInPreparation();
    await incognitoChatService.deleteAllChats();
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.waiting-connection,incognito-chats.storage.tab-only
  it("leave in their order, once, and their status stays in the tab", async () => {
    await incognitoChatService.storeMessages("c1", [
      row("done", "sending"), row("reply", "waiting_for_internet", "assistant"),
      row("first", "waiting_for_internet"), row("checked", "waiting_for_internet"), row("second", "waiting_for_internet"),
    ]);
    holdMessageInPreparation("checked");
    send.mockImplementation(async ({ message_id }) => expect(isIncognitoResend(message_id)).toBe(true));
    await resendWaitingIncognito(host);
    await resendWaitingIncognito(host);
    expect(send.mock.calls.map(([message]) => `${message.message_id} ${message.status}`)).toEqual(["first sending", "second sending"]);
    expect(tell).toHaveBeenCalledWith(expect.objectContaining({ chat_id: "c1", message_id: "first" }), "sending");
    expect(isIncognitoResend("first")).toBe(false);
    expect(saved).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.waiting-connection
  it("wait again when sending failed, but keep what the sender noted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await incognitoChatService.storeMessages("c1", [row("lost", "waiting_for_internet"), row("bad", "waiting_for_internet")]);
    send.mockImplementation(async (message) => {
      if (message.message_id === "bad") await setMessageStatus(message, "failed");
      throw new Error("not sent");
    });
    await resendWaitingIncognito(host);
    expect(await statuses()).toEqual(["lost waiting_for_internet", "bad failed"]);
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.waiting-connection
  it("do not leave without a connection or after their chat was deleted", async () => {
    await incognitoChatService.storeMessages("c1", [row("first", "waiting_for_internet"), row("second", "waiting_for_internet")]);
    online = false;
    await resendWaitingIncognito(host);
    expect(send).not.toHaveBeenCalled();
    online = true;
    send.mockImplementation(async () => incognitoChatService.deleteAllChats());
    await resendWaitingIncognito(host);
    expect(send).toHaveBeenCalledOnce();
  });

  // contract-test: supporting surface=gui.web assertions=chats.message.identity-idempotent
  it("leave the status of a saved message where it always was", async () => {
    await setMessageStatus({ chat_id: "saved", message_id: "m" }, "failed");
    expect(saved).toHaveBeenCalledExactlyOnceWith("m", "failed");
  });
});
