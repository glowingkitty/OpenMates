import { describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";

vi.mock("../../stores/signupState", () => ({
  forcedLogoutInProgress: writable(false), isLoggingOut: writable(false),
}));
vi.mock("../../demo_chats/convertToChat", () => ({ isPublicChat: () => true }));
vi.mock("../anonymousChatIds", () => ({ isAnonymousChatId: () => false }));

describe("Apps legacy chat metadata write guard", () => {
  // contract-test: direct surface=gui.web assertions=apps.library.embeds-account-paginated
  it("rejects an account switch after transaction setup but before the IndexedDB put", async () => {
    const { addChat } = await import("../db/chatCrudOperations");
    let releaseTransaction: ((value: unknown) => void) | undefined;
    const put = vi.fn();
    const transaction = { objectStore: () => ({ put }), error: null };
    const db = {
      db: {} as IDBDatabase,
      CHATS_STORE_NAME: "chats",
      init: vi.fn(async () => {}),
      getTransaction: vi.fn(() => new Promise((resolve) => { releaseTransaction = resolve; })),
    };
    let activeUser = "account-a";
    const saving = addChat(db as never, {
      chat_id: "demo-apps-legacy-guard", encrypted_title: "ciphertext", created_at: 1, updated_at: 1,
    } as never, undefined, {
      isFromSync: true,
      writeGuard: () => { if (activeUser !== "account-a") throw new Error("account changed"); },
    });
    await vi.waitFor(() => expect(releaseTransaction).toBeTypeOf("function"));
    activeUser = "account-b";
    releaseTransaction?.(transaction);
    await expect(saving).rejects.toThrow("account changed");
    expect(put).not.toHaveBeenCalled();
  });
});

describe("A sync answer from before a deletion", () => {
  // contract-test: direct surface=gui.web assertions=sync.deletion.confirmed-by-the-server
  it("stores the chat no more when the deletion overtakes the write, and stores it when that was refused", async () => {
    const { addChat } = await import("../db/chatCrudOperations");
    const { forgetDeletedChat, rememberDeletedChat } = await import("../deletedMessages");
    const releases: Array<() => void> = [];
    const put = vi.fn(() => ({}));
    const db = {
      db: {} as IDBDatabase,
      CHATS_STORE_NAME: "chats",
      init: vi.fn(async () => {}),
      getTransaction: vi.fn(() => new Promise((resolve) => {
        const transaction = { objectStore: () => ({ put }), error: null, oncomplete: null as null | (() => void) };
        releases.push(() => { resolve(transaction); setTimeout(() => transaction.oncomplete?.(), 0); });
      })),
    };
    const chat = { chat_id: "demo-overtaken", encrypted_title: "ciphertext", created_at: 1, updated_at: 1 } as never;

    const overtaken = addChat(db as never, chat, undefined, { isFromSync: true });
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    rememberDeletedChat("demo-overtaken");
    releases[0]();
    await overtaken;
    expect(put).not.toHaveBeenCalled();

    forgetDeletedChat("demo-overtaken");
    const refused = addChat(db as never, chat, undefined, { isFromSync: true });
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases[1]();
    await refused;
    expect(put).toHaveBeenCalledTimes(1);
  });
});
