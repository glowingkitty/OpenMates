// contract-test-file: tooling
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Chat } from "../../types/chat";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("../chatRecoveryVersionRefresh", () => ({ refreshRecoveryChatVersion: refresh }));

import { endConflictedTurn, forgetVersionConflict, isVersionConflict, needsServerVersion, serverVersionForRetry } from "../conflictedTurnRetry";
import { PreflightRejectionError } from "../preflightAcknowledgement";
import { invalidateWorkspaceCaches } from "../workspaceCacheLifecycle";

const chat = { chat_id: "chat", messages_v: 4 } as Chat;
let log: string[] = [];
let current = true;
const steps = {
  isCurrent: () => current,
  dropFrame: async () => { log.push("drop"); },
  setStatus: async (status: string) => { log.push(status); },
  reconnect: () => { log.push("reconnect"); },
};

describe("a question refused because the chat had another version", () => {
  beforeEach(() => {
    log = [];
    current = true;
    forgetVersionConflict("question");
    refresh.mockReset();
  });

  it("is sent once more by itself and is then shown as not sent", async () => {
    await endConflictedTurn("question", steps);
    expect(log).toEqual(["drop", "sending", "reconnect"]);
    expect(needsServerVersion("question")).toBe(true);
    log = [];
    await endConflictedTurn("question", steps);
    expect(log).toEqual(["drop", "failed"]);
  });

  it("begins anew after the server took it", async () => {
    await endConflictedTurn("question", steps);
    forgetVersionConflict("question");
    expect(needsServerVersion("question")).toBe(false);
  });

  it("touches nothing after the account changed", async () => {
    current = false;
    await endConflictedTurn("question", steps);
    expect(log).toEqual([]);
    expect(needsServerVersion("question")).toBe(false);
  });

  it("does not reconnect when the account changes in between", async () => {
    await endConflictedTurn("question", { ...steps, setStatus: async () => { current = false; } });
    expect(log).toEqual(["drop"]);
  });

  it("forgets everything with the account's other caches", async () => {
    await endConflictedTurn("question", steps);
    invalidateWorkspaceCaches();
    expect(needsServerVersion("question")).toBe(false);
  });

  it("expects the server's version and sends nothing without one", async () => {
    refresh.mockResolvedValueOnce({ ...chat, messages_v: 6 }).mockResolvedValueOnce(null);
    expect(await serverVersionForRetry(chat)).toBe(6);
    await expect(serverVersionForRetry(chat)).rejects.toThrow();
  });

  it("only this refusal counts", () => {
    expect(isVersionConflict(new PreflightRejectionError("version_conflict", ""))).toBe(true);
    expect(isVersionConflict(new PreflightRejectionError("preflight_mismatch", ""))).toBe(false);
    expect(isVersionConflict(new Error("version_conflict"))).toBe(false);
  });
});
