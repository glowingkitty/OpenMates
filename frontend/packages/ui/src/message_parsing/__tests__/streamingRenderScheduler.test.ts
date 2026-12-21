// frontend/packages/ui/src/message_parsing/__tests__/streamingRenderScheduler.test.ts
// Defines the bounded leading/trailing scheduler used by streamed chat messages.
// Continuous chunks must not starve rendering or trigger token-level compilation.
// Completion applies only a newer final revision and always clears pending work.
// Spec: docs/specs/streaming-message-render-convergence/spec.yml

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StreamingRenderScheduler } from "../streamingRenderScheduler";

describe("StreamingRenderScheduler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // contract-test: supporting surface=gui.web assertions=chats.streaming.web-chunk-fade
  it("publishes immediately when the previous cadence window already closed", () => {
    const onFlush = vi.fn();
    const scheduler = new StreamingRenderScheduler<string>({ intervalMs: 80, onFlush });
    scheduler.seedRenderedRevision(1);
    vi.advanceTimersByTime(80);

    scheduler.update("First word", 2);

    expect(onFlush).toHaveBeenCalledExactlyOnceWith("First word", 2, "stream");
    expect(vi.getTimerCount()).toBe(0);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence
  it("flushes continuous 30ms updates without exceeding the 80ms cadence", () => {
    const flushes: Array<{ value: string; revision: number; reason: string; at: number }> = [];
    const scheduler = new StreamingRenderScheduler<string>({
      intervalMs: 80,
      onFlush: (value, revision, reason) => {
        flushes.push({ value, revision, reason, at: Date.now() });
      },
    });

    for (let revision = 1; revision <= 34; revision += 1) {
      scheduler.update(`snapshot-${revision}`, revision);
      vi.advanceTimersByTime(30);
    }

    expect(flushes[0]).toMatchObject({ value: "snapshot-1", revision: 1, reason: "stream" });
    expect(flushes.length).toBeGreaterThan(10);
    expect(flushes.length).toBeLessThanOrEqual(14);
    expect(Math.max(...flushes.slice(1).map((entry, index) => entry.at - flushes[index].at))).toBeLessThanOrEqual(80);
    expect(flushes[flushes.length - 1]?.revision).toBeGreaterThanOrEqual(32);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence
  it("coalesces pending updates and applies a newer final revision at most once", () => {
    const onFlush = vi.fn();
    const scheduler = new StreamingRenderScheduler<string>({ intervalMs: 80, onFlush });

    scheduler.update("one", 1);
    scheduler.update("two", 2);
    scheduler.update("three", 3);
    expect(onFlush).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(80);
    expect(onFlush).toHaveBeenLastCalledWith("three", 3, "stream");

    scheduler.complete("three", 3);
    scheduler.complete("three", 3);
    expect(onFlush).toHaveBeenCalledTimes(2);

    scheduler.complete("four", 4);
    scheduler.complete("four", 4);
    expect(onFlush).toHaveBeenCalledTimes(3);
    expect(onFlush).toHaveBeenLastCalledWith("four", 4, "complete");
    expect(vi.getTimerCount()).toBe(0);
  });

  // contract-test: supporting surface=gui.web assertions=chats.rendering.assistant-document-convergence
  it("flushes a newly complete semantic block without waiting for the cadence timer", () => {
    const onFlush = vi.fn();
    const scheduler = new StreamingRenderScheduler<string>({ intervalMs: 80, onFlush });

    scheduler.update("prefix", 1);
    scheduler.update("prefix\n\nclosed block", 2);
    scheduler.flushSemanticBoundary();

    expect(onFlush).toHaveBeenCalledTimes(2);
    expect(onFlush).toHaveBeenLastCalledWith("prefix\n\nclosed block", 2, "stream");
    expect(vi.getTimerCount()).toBe(0);
  });
});
