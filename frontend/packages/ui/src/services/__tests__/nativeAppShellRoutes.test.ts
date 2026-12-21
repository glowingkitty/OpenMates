// Apple app notification taps reach the web app at any point of its start.
// The shell hands the tapped chat's hash route to `openNativeRoute` (via
// `window.__openmatesOpenNativeRoute`); the page opens it once it can navigate.
// Spec: apple-web-interface.push.tap-opens-chat
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config/api", () => ({ getApiEndpoint: (path: string) => path }));

async function freshBridge() {
  vi.resetModules();
  return import("../nativeAppShell");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("native notification routes", () => {
  // contract-test: direct surface=gui.web assertions=apple-web-interface.push.tap-opens-chat
  it("keeps a tap that arrives while the app is still booting and opens it once the page can navigate", async () => {
    const bridge = await freshBridge();
    bridge.openNativeRoute("chat-id=c-1&message-id=m-1");
    const consumer = vi.fn();
    bridge.consumeNativeRoutes(consumer);
    await Promise.resolve();
    expect(consumer).toHaveBeenCalledTimes(1);
    expect(consumer).toHaveBeenCalledWith("#chat-id=c-1&message-id=m-1");
  });

  // contract-test: direct surface=gui.web assertions=apple-web-interface.push.tap-opens-chat
  it("opens a tap right away when the app is running, also for the chat that is already in the URL", async () => {
    const bridge = await freshBridge();
    const consumer = vi.fn();
    bridge.consumeNativeRoutes(consumer);
    bridge.openNativeRoute("#chat-id=c-2");
    bridge.openNativeRoute("#chat-id=c-2");
    await Promise.resolve();
    // No hashchange is needed: the same chat twice is delivered twice.
    expect(consumer).toHaveBeenCalledTimes(2);
  });

  // contract-test: direct surface=gui.web assertions=apple-web-interface.push.tap-opens-chat
  it("keeps only the newest of several taps before the page is ready and stops after unregistering", async () => {
    const bridge = await freshBridge();
    bridge.openNativeRoute("#chat-id=old");
    bridge.openNativeRoute("#chat-id=new&delivery-id=d&workflow-id=w&run-id=r&workflow-tab=runs");
    const first = vi.fn();
    const stop = bridge.consumeNativeRoutes(first);
    await Promise.resolve();
    expect(first).toHaveBeenCalledTimes(1);
    expect(first).toHaveBeenCalledWith("#chat-id=new&delivery-id=d&workflow-id=w&run-id=r&workflow-tab=runs");
    stop();
    bridge.openNativeRoute("#chat-id=later");
    const second = vi.fn();
    bridge.consumeNativeRoutes(second);
    await Promise.resolve();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith("#chat-id=later");
  });

  // contract-test: direct surface=gui.web assertions=apple-web-interface.push.tap-opens-chat
  it("ignores empty routes and logs a failed opening instead of throwing", async () => {
    const bridge = await freshBridge();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const consumer = vi.fn().mockRejectedValue(new Error("boom"));
    bridge.consumeNativeRoutes(consumer);
    bridge.openNativeRoute("");
    expect(consumer).not.toHaveBeenCalled();
    bridge.openNativeRoute("#chat-id=c-3");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(warn).toHaveBeenCalled();
  });
});
