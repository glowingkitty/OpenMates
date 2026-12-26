// contract-test-file: tooling
import { beforeEach, describe, expect, it } from "vitest";
import { forgetDeletedChat, forgetDeletedMessage, rememberDeletedChat, rememberDeletedMessage, withoutDeletedMessages } from "../deletedMessages";

const rows = [{ message_id: "a" }, { message_id: "b" }];

describe("messages the server named as deleted", () => {
  beforeEach(() => localStorage.clear());

  it("are left out of a later read, every other one stays", () => {
    expect(withoutDeletedMessages(rows)).toEqual(rows);
    rememberDeletedMessage("a");
    expect(withoutDeletedMessages(rows)).toEqual([{ message_id: "b" }]);
  });

  it("keeps the newest entries only", () => {
    for (let i = 0; i <= 500; i += 1) rememberDeletedMessage(`m${i}`);
    expect(withoutDeletedMessages([{ message_id: "m0" }, { message_id: "m1" }, { message_id: "m500" }])).toEqual([{ message_id: "m0" }]);
  });

  it("removes nothing when the note cannot be read", () => {
    localStorage.setItem("openmates_deleted_messages", "{");
    expect(withoutDeletedMessages(rows)).toEqual(rows);
  });

  it("shows a message again whose deletion the server refused", () => {
    rememberDeletedMessage("a");
    forgetDeletedMessage("a");
    expect(withoutDeletedMessages(rows)).toEqual(rows);
  });

  it("leaves out the messages of a deleted chat, until the server refused that deletion", () => {
    const messages = [{ message_id: "a", chat_id: "gone" }, { message_id: "b", chat_id: "kept" }];
    rememberDeletedChat("gone");
    expect(withoutDeletedMessages(messages)).toEqual([messages[1]]);
    forgetDeletedChat("gone");
    expect(withoutDeletedMessages(messages)).toEqual(messages);
  });
});
