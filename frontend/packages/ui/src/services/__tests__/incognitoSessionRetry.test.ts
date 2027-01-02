import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createIncognitoSessionRetry, type IncognitoSessionRetry } from "../incognitoSessionRetry";
import { registerVectorBackedWsUnit } from "../rustCore/__tests__/wsVectorBackedUnit";

const question = (id: string, incognito = true) => ({ chat_id: "c1", is_incognito: incognito, message: { message_id: id } });
const TYPE = "chat_message_added";

describe("an Incognito question refused for want of a live session", () => {
  const renewConnection = vi.fn();
  const tell = vi.fn();
  const send = vi.fn<(payload: unknown) => Promise<void>>();
  let retry: IncognitoSessionRetry;
  let unregister: () => void;

  beforeAll(() => { unregister = registerVectorBackedWsUnit(); });
  afterAll(() => unregister());
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.clearAllMocks();
    send.mockResolvedValue(undefined);
    retry = createIncognitoSessionRetry({ renewConnection, send, tell });
  });
  afterEach(() => {
    retry.drop();
    vi.useRealTimers();
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.refused-session
  it("is sent again, the same one, on a new connection", async () => {
    retry.sent(TYPE, question("m1"));
    retry.sent(TYPE, question("m2"));
    await retry.refused({ message_id: "m1" });
    expect(renewConnection).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([[question("m1")]]);
    expect(tell).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.refused-session
  it("opens one connection for two questions refused together", async () => {
    send.mockReturnValue(new Promise(() => undefined));
    retry.sent(TYPE, question("m1"));
    retry.sent(TYPE, question("m2"));
    await Promise.all([retry.refused({ message_id: "m1" }), retry.refused({ message_id: "m2" })]);
    expect(renewConnection).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(2);
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.refused-session
  it("gives up after three tries and tells the person", async () => {
    send.mockImplementation(async (payload) => retry.sent(TYPE, payload));
    retry.sent(TYPE, question("m1"));
    for (let i = 0; i < 3; i++) await retry.refused({ message_id: "m1" });
    expect(tell).not.toHaveBeenCalled();
    await retry.refused({ message_id: "m1" });
    expect(send).toHaveBeenCalledTimes(3);
    expect(tell).toHaveBeenCalledTimes(1);
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.refused-session
  it("never holds a saved chat's question", async () => {
    retry.sent(TYPE, question("m1", false));
    await retry.refused({ message_id: "m1" });
    expect(send).not.toHaveBeenCalled();
    expect(tell).toHaveBeenCalledTimes(1);
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.refused-session
  it("forgets the question after a while", async () => {
    retry.sent(TYPE, question("m1"));
    vi.advanceTimersByTime(30_000);
    await retry.refused({ message_id: "m1" });
    expect(send).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.refused-session
  it("does nothing more once the person has logged out", async () => {
    retry.sent(TYPE, question("m1"));
    const refused = retry.refused({ message_id: "m1" });
    retry.drop();
    await refused;
    expect(renewConnection).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(tell).not.toHaveBeenCalled();
  });

  // contract-test: supporting surface=gui.web assertions=incognito-chats.send.refused-session
  it("tells when the new connection fails", async () => {
    send.mockRejectedValue(new Error("offline"));
    retry.sent(TYPE, question("m1"));
    await retry.refused({ message_id: "m1" });
    await vi.waitFor(() => expect(tell).toHaveBeenCalledTimes(1));
  });
});
