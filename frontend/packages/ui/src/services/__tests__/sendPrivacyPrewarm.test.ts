/**
 * One scan per text (TASK-3289, speed follow-up): the send-time privacy check reuses
 * the typing-time scan of the same text and policy without consuming it, so the send
 * that follows takes that very result instead of scanning again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendPrepCall = vi.fn();
const beginPersonalPrivacyForFocusedSend = vi.fn();
vi.mock('../preparedPrivacyForSend', () => ({ beginPersonalPrivacyForFocusedSend, privacyReceiptFacts: () => ({}) }));
vi.mock('../rustCore/send/sendPrepUnitClient', () => ({ sendPrepCall }));

async function load() {
  vi.resetModules();
  vi.stubEnv('VITE_OPENMATES_RUST_CORE', '1');
  return import('../sendPrivacyPrewarm');
}

describe('send privacy prewarm scan reuse', () => {
  beforeEach(() => {
    sendPrepCall.mockReset();
    sendPrepCall.mockImplementation(async (_unit: string, request: Record<string, string>) => ({
      reuse: request.prewarmedText === request.finalText && request.prewarmedPolicy === request.finalPolicy,
    }));
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.nothing-replaced-unseen
  it('lets the check and then the send share one scan of the same text', async () => {
    const prewarm = await load();
    const result = Promise.resolve({ result: 'scanned once' });
    prewarm.registerPrewarmedScan({ text: 'Hi Jonas', policy: 'p1', result });

    // The async lookup resolves to the scan's own result (the same scan, not a new one).
    expect(await prewarm.peekPrewarmedScan('Hi Jonas', 'p1')).toEqual({ result: 'scanned once' });
    // Peeking keeps it registered: the send still takes the same result.
    expect(await prewarm.takePrewarmedScan('Hi Jonas', 'p1')).toEqual({ result: 'scanned once' });
    expect(await prewarm.takePrewarmedScan('Hi Jonas', 'p1')).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.nothing-replaced-unseen
  it('never reuses a scan of other text or under another policy', async () => {
    const prewarm = await load();
    prewarm.registerPrewarmedScan({ text: 'Hi Jonas', policy: 'p1', result: Promise.resolve({}) });

    expect(await prewarm.peekPrewarmedScan('Hi Jonas Albrecht', 'p1')).toBeNull();
    expect(await prewarm.peekPrewarmedScan('Hi Jonas', 'p2')).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.nothing-replaced-unseen
  it('does not hand out a scan that was replaced while Rust compared', async () => {
    const prewarm = await load();
    prewarm.registerPrewarmedScan({ text: 'Hi Jonas', policy: 'p1', result: Promise.resolve('old') });
    sendPrepCall.mockImplementationOnce(async () => {
      prewarm.registerPrewarmedScan({ text: 'Hi Jonas', policy: 'p1', result: Promise.resolve('newer') });
      return { reuse: true };
    });

    expect(await prewarm.peekPrewarmedScan('Hi Jonas', 'p1')).toBeNull();
  });

  // contract-test: supporting surface=gui.web assertions=chats.send.immediate-admission
  it('uses the settings read at the press, never those read while the person typed', async () => {
    const prewarm = await load();
    beginPersonalPrivacyForFocusedSend.mockResolvedValueOnce({ generation: 'while typing' }).mockResolvedValueOnce({ generation: 'at the press' });
    sendPrepCall.mockResolvedValue({ decision: 'reuse' });
    prewarm.composerTextPresence(true);
    await vi.waitFor(() => expect(beginPersonalPrivacyForFocusedSend).toHaveBeenCalledTimes(1));
    prewarm.requestReceiptAtSend();

    expect(await prewarm.takePrewarmedReceipt(() => {})).toEqual({ generation: 'at the press' });
    expect(await prewarm.takePrewarmedReceipt(() => {}), 'and only once').toBeNull();
  });
});
