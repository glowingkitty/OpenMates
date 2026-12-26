import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { createWebPIIDocumentScanContext, createWebPIIScanContext, WEB_PII_DOCUMENT_BUDGET_MS, WEB_PII_MAX_ENHANCED_CHARS, WEB_PII_PREVIEW_STALL_MS, WEB_PII_SCAN_BUDGET_MS, detectPIIForWeb, WebPIIResetError, WebPIISupersededError, isWebPIIModelSupported, isWebPIIModelEnabled, preloadWebPIIDetector, resetWebPIIDetector, webPIIDetectorState } from '../webPIIDetectionService';
import * as basicDetector from '../piiDetectionService';
import { buildWebPIIWindows } from '../webPIIWindows';

const preferences = vi.hoisted(() => ({
  set: (_value: { masterEnabled: boolean; enhancedEnabled: boolean; categories?: Record<string, boolean> }) => {},
  ready: (_value: boolean) => {},
  beforeReady: undefined as ((value: boolean) => void) | undefined,
}));
const network = vi.hoisted(() => ({
  initialize: vi.fn(async () => {}), dispose: vi.fn(),
  onViolation: undefined as (() => void) | undefined,
}));
vi.mock('../../../../stores/personalDataStore', async () => {
  const { writable } = await import('svelte/store');
  const settings = writable({ masterEnabled: true, enhancedEnabled: true, categories: {} });
  const enhancementReady = writable(true);
  // Model the composer subscriber registered before the detector lifecycle.
  enhancementReady.subscribe(value => preferences.beforeReady?.(value));
  preferences.set = value => settings.set({ ...value, categories: value.categories ?? {} });
  preferences.ready = value => enhancementReady.set(value);
  const { isPIICategoryOn } = await import('../../../../services/privacyChoices');
  return { isPIICategoryOn, personalDataStore: { settings, enhancementReady } };
});
vi.mock('../webPIINetworkBroker', () => ({ createWebPIINetworkBroker: (_worker: unknown, options: { onViolation: () => void }) => {
  network.onViolation = options.onViolation;
  return { initialize: network.initialize, dispose: network.dispose, handleMessage: () => false };
} }));

class FakeWorker {
  static workers: FakeWorker[] = [];
  onmessage?: (event: { data: unknown }) => void;
  onerror?: () => void;
  onmessageerror?: () => void;
  messages: Array<{ id: number; kind: string; text?: string }> = [];
  terminated = false;
  constructor() { FakeWorker.workers.push(this); }
  postMessage(message: { id: number; kind: string; text?: string }) { this.messages.push(message); }
  terminate() { this.terminated = true; }
  respond(index: number, extra = {}) { this.onmessage?.({ data: { id: this.messages[index].id, items: [], ...extra } }); }
}
const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

beforeEach(() => {
  vi.stubEnv('VITE_ENV', 'development');
  vi.stubGlobal('Worker', FakeWorker);
  FakeWorker.workers = [];
  preferences.beforeReady = undefined;
  resetWebPIIDetector();
  preferences.set({ masterEnabled: true, enhancedEnabled: true });
  preferences.ready(true);
  network.initialize.mockResolvedValue(undefined);
  network.dispose.mockClear();
});
afterEach(() => { resetWebPIIDetector(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('browser PII runtime lifecycle', () => {
  // contract-test: direct surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.local-bounded-inference
  it('does not reset a warmup started by an earlier readiness subscriber', async () => {
    isWebPIIModelEnabled();
    preferences.ready(false);
    let loading: Promise<void> | undefined;
    preferences.beforeReady = value => {
      if (value) { loading = preloadWebPIIDetector(); void loading.catch(() => {}); }
    };
    preferences.ready(true);
    await tick();
    const active = FakeWorker.workers[0];
    expect(FakeWorker.workers).toHaveLength(1);
    expect(active.terminated).toBe(false);
    expect(active.messages.map(message => message.kind)).toEqual(['load']);
    active.respond(0);
    await expect(loading).resolves.toBeUndefined();
    expect(get(webPIIDetectorState).status).toBe('ready');
    preferences.beforeReady = undefined;
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('ignores an old stored enhancedEnabled:false and still uses the model', () => {
    preferences.set({ masterEnabled: true, enhancedEnabled: false });
    expect(isWebPIIModelEnabled()).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.enhanced-default-and-opt-out
  it('keeps full basic options without creating a worker when the master switch is off or preferences have not hydrated', async () => {
    const text = 'Amina anna@example.com +1 202-555-0183';
    const options = { personalDataEntries: [{ id: 'name', textToHide: 'Amina', replaceWith: 'MY_NAME' }], disabledCategories: new Set(['phone_numbers']) };
    preferences.set({ masterEnabled: false, enhancedEnabled: true });
    expect(isWebPIIModelSupported()).toBe(true);
    expect(isWebPIIModelEnabled()).toBe(false);
    await preloadWebPIIDetector();
    await expect(detectPIIForWeb(text, options)).resolves.toEqual(basicDetector.detectPII(text, options));
    preferences.set({ masterEnabled: true, enhancedEnabled: true });
    preferences.ready(false);
    const captured = createWebPIIScanContext();
    await preloadWebPIIDetector();
    preferences.ready(true);
    await expect(detectPIIForWeb(text, options, captured)).resolves.toEqual(basicDetector.detectPII(text, options));
    expect(FakeWorker.workers).toHaveLength(0);
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.licensing-egress-boundary
  it('terminates and disposes active inference immediately when the master switch turns off and rejects obsolete results', async () => {
    const scan = detectPIIForWeb('anna@example.com');
    const rejected = expect(scan).rejects.toThrow('reset');
    const active = FakeWorker.workers[0];
    await tick(); active.respond(0); await tick();
    preferences.set({ masterEnabled: false, enhancedEnabled: true });
    await rejected;
    expect(active.terminated).toBe(true);
    expect(network.dispose).toHaveBeenCalled();
    active.respond(1, { items: [{ label: 'EMAIL', original: 'anna@example.com', start: 0, end: 16, confidence: 1 }] });
    await expect(detectPIIForWeb('anna@example.com')).resolves.toEqual(basicDetector.detectPII('anna@example.com'));
    expect(FakeWorker.workers).toHaveLength(1);
    expect(get(webPIIDetectorState).status).toBe('disabled');
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.licensing-egress-boundary
  it('falls back immediately on a broker policy violation even when SDK licensing would ignore it', async () => {
    const scan = detectPIIForWeb('anna@example.com', {}, createWebPIIDocumentScanContext());
    await tick();
    network.onViolation!();
    await expect(scan).resolves.toEqual(basicDetector.detectPII('anna@example.com'));
    expect(FakeWorker.workers[0].terminated).toBe(true);
    expect(get(webPIIDetectorState).status).toBe('error');
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.enhanced-default-and-opt-out,pii.web.licensing-egress-boundary
  it('cannot post a load after switching protection off interrupts broker initialization', async () => {
    let initialized!: () => void;
    network.initialize.mockReturnValueOnce(new Promise<void>(resolve => { initialized = resolve; }));
    const loading = preloadWebPIIDetector();
    const rejected = expect(loading).rejects.toThrow('reset');
    const original = FakeWorker.workers[0];
    preferences.set({ masterEnabled: false, enhancedEnabled: true });
    initialized();
    await rejected; await tick();
    expect(original.messages).toEqual([]);
    expect(original.terminated).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('enables official production hosts by default and rejects lookalike hosts', async () => {
    expect(isWebPIIModelEnabled()).toBe(true); // jsdom localhost
    for (const [hostname, enabled] of [['app.dev.openmates.org', true], ['localhost', true], ['127.0.0.1', true], ['openmates.org', true], ['app.openmates.org', true], ['app.dev.openmates.org.evil.example', false], ['preview.openmates.org', false]] as const) {
      vi.stubGlobal('window', { location: { hostname } });
      expect(isWebPIIModelSupported()).toBe(enabled);
      expect(isWebPIIModelEnabled()).toBe(enabled);
    }
    vi.stubGlobal('window', { location: { hostname: 'app.openmates.org' } });
    vi.stubEnv('VITE_ENV', 'production');
    expect(isWebPIIModelEnabled()).toBe(true);
    const loading = preloadWebPIIDetector();
    await tick();
    expect(FakeWorker.workers).toHaveLength(1);
    FakeWorker.workers[0].respond(0);
    await loading;
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('returns full basic protection for every queued document scan on model error until explicit reset', async () => {
    const firstText = 'anna@example.com +1 202-555-0183';
    const secondText = 'Amina uses 192.0.2.42';
    const options = { disabledCategories: new Set(['phone_numbers']), personalDataEntries: [{ id: 'name', textToHide: 'Amina', replaceWith: 'MY_NAME' }] };
    const first = detectPIIForWeb(firstText, options, createWebPIIDocumentScanContext());
    const second = detectPIIForWeb(secondText, options, createWebPIIDocumentScanContext());
    const firstBasic = basicDetector.detectPII(firstText, options);
    const secondBasic = basicDetector.detectPII(secondText, options);
    options.disabledCategories.clear();
    options.personalDataEntries[0].replaceWith = 'CHANGED_AFTER_ENQUEUE';
    await tick(); FakeWorker.workers[0].respond(0, { error: true });
    await expect(first).resolves.toEqual(firstBasic);
    await expect(second).resolves.toEqual(secondBasic);
    expect(get(webPIIDetectorState).status).toBe('error');
    await expect(detectPIIForWeb(firstText, {}, createWebPIIDocumentScanContext())).resolves.toEqual(basicDetector.detectPII(firstText));
    expect(FakeWorker.workers).toHaveLength(1);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('keeps regex exclusions in the fallback after inference failure', async () => {
    const text = 'anna@example.com and bob@example.com';
    const excludedIds = new Set([basicDetector.detectPII(text)[0].id]);
    const options = { excludedIds };
    const scan = detectPIIForWeb(text, options, createWebPIIDocumentScanContext());
    const expected = basicDetector.detectPII(text, options).filter(match => match.type === 'EMAIL');
    excludedIds.clear();
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    worker.respond(1, { error: true });
    await expect(scan).resolves.toEqual(expected);
    expect(get(webPIIDetectorState).status).toBe('error');
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('falls back on malformed model offsets and preserves the enhanced error state', async () => {
    const text = 'Amina anna@example.com';
    const scan = detectPIIForWeb(text, {}, createWebPIIDocumentScanContext());
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    worker.respond(1, { items: [{ label: 'GIVEN_NAME', original: 'Amina', start: 1, end: 6, confidence: 1 }] });
    await expect(scan).resolves.toEqual(basicDetector.detectPII(text));
    expect(get(webPIIDetectorState).status).toBe('error');
    expect(worker.terminated).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('propagates a genuine basic detector failure before starting model work', async () => {
    vi.spyOn(basicDetector, 'detectPII').mockImplementationOnce(() => { throw new Error('basic detector unavailable'); });
    await expect(detectPIIForWeb('anna@example.com')).rejects.toThrow('basic detector unavailable');
    expect(FakeWorker.workers).toHaveLength(0);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('reset during load cannot publish stale ready/error or send old text to a new worker', async () => {
    const stale = detectPIIForWeb('old text');
    const rejected = expect(stale).rejects.toThrow('reset');
    const old = FakeWorker.workers[0];
    await tick();
    resetWebPIIDetector();
    const loading = preloadWebPIIDetector();
    const current = FakeWorker.workers[1];
    old.respond(0); old.onerror?.();
    await rejected; await tick();
    expect(get(webPIIDetectorState).status).toBe('loading');
    expect(current.terminated).toBe(false);
    expect(current.messages.map(m => m.kind)).toEqual(['load']);
    await tick(); current.respond(0); await loading;
    expect(get(webPIIDetectorState).status).toBe('ready');
    expect(current.messages).toHaveLength(1);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('rejects inference cancelled by reset instead of returning captured basic matches', async () => {
    const scan = detectPIIForWeb('anna@example.com');
    const rejected = expect(scan).rejects.toThrow('reset');
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    resetWebPIIDetector();
    worker.respond(1, { error: true });
    await rejected;
    expect(get(webPIIDetectorState).status).toBe('disabled');
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('coalesces queued previews while preserving every send and snapshots options', async () => {
    const loading = preloadWebPIIDetector();
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await loading;
    const active = detectPIIForWeb('Amina', {}, { purpose: 'preview' });
    await tick();
    const superseded = detectPIIForWeb('old preview', {}, { purpose: 'preview' });
    const disabledCategories = new Set(['names']);
    const send = detectPIIForWeb('Amina', { disabledCategories });
    const latest = detectPIIForWeb('new preview', {}, { purpose: 'preview' });
    disabledCategories.clear();
    await expect(superseded).resolves.toEqual([]);
    const name = [{ label: 'GIVEN_NAME', original: 'Amina', start: 0, end: 5, confidence: 1 }];
    worker.respond(1, { items: name }); await active; await tick();
    worker.respond(2, { items: name }); await expect(send).resolves.toEqual([]); await tick();
    worker.respond(3); await latest;
    expect(worker.messages.map(m => m.text).filter(Boolean)).toEqual(['Amina', 'Amina', 'new preview']);
  });

  // figma-visual-proof: not-required (scan queue behavior, no UI)
  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('drops stale queued typing-time scans but never a click-time send scan', async () => {
    const loading = preloadWebPIIDetector();
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await loading;
    const running = detectPIIForWeb('Amina', {}, { purpose: 'send', supersedable: true });
    await tick();
    const stale = detectPIIForWeb('older text', {}, { purpose: 'send', supersedable: true });
    const click = detectPIIForWeb('click text', {});
    const latest = detectPIIForWeb('final text', {}, { purpose: 'send', supersedable: true });
    await expect(stale).rejects.toBeInstanceOf(WebPIISupersededError);
    worker.respond(1); await running; await tick();
    worker.respond(2); await click; await tick();
    worker.respond(3); await latest;
    expect(worker.messages.map(m => m.text).filter(Boolean)).toEqual(['Amina', 'click text', 'final text']);
  });

  // figma-visual-proof: not-required (scan queue behavior, no UI)
  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('names a reset as the reason for every dropped scan, so that Send can scan the same text again', async () => {
    const loading = preloadWebPIIDetector();
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await loading;
    const running = detectPIIForWeb('Amina', {}, { purpose: 'send', supersedable: true });
    await tick();
    const queued = detectPIIForWeb('click text', {});
    const outcomes = Promise.all([running, queued].map(scan => scan.catch((error: Error) => error)));
    resetWebPIIDetector();
    for (const outcome of await outcomes) expect(outcome).toBeInstanceOf(WebPIIResetError);
    const again = detectPIIForWeb('Amina', {}); await tick();
    const next = FakeWorker.workers[FakeWorker.workers.length - 1];
    next.respond(0); await tick();
    next.respond(1, { items: [{ label: 'GIVEN_NAME', original: 'Amina', start: 0, end: 5, confidence: 1 }] });
    await expect(again).resolves.toMatchObject([{ match: 'Amina' }]);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('bypasses enhancement for large preview text without posting it and preserves all basic options', async () => {
    const text = `Amina anna@example.com bob@example.com +1 202-555-0183 ${'x'.repeat(WEB_PII_MAX_ENHANCED_CHARS)}`;
    const options = {
      personalDataEntries: [{ id: 'name', textToHide: 'Amina', replaceWith: 'MY_NAME' }],
      disabledCategories: new Set(['phone_numbers']),
      excludedIds: new Set([basicDetector.detectPII(text).find(match => match.match === 'bob@example.com')!.id]),
    };
    await expect(detectPIIForWeb(text, options, { purpose: 'preview' })).resolves.toEqual(basicDetector.detectPII(text, options).filter(match => match.match !== 'bob@example.com'));
    expect(FakeWorker.workers).toHaveLength(0);
    expect(get(webPIIDetectorState).fallbackReason).toBe('size');
    const loading = preloadWebPIIDetector();
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await loading;
    await detectPIIForWeb(text, options, { purpose: 'preview' });
    expect(worker.messages.map(message => message.kind)).toEqual(['load']);
    expect(worker.terminated).toBe(false);
    expect(get(webPIIDetectorState).status).toBe('ready');
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('bounds queue and first-load waits while allowing background loading to finish', async () => {
    vi.useFakeTimers();
    const first = detectPIIForWeb('anna@example.com', {}, createWebPIIDocumentScanContext());
    const queued = detectPIIForWeb('bob@example.com', {}, createWebPIIDocumentScanContext());
    const worker = FakeWorker.workers[0];
    await vi.advanceTimersByTimeAsync(WEB_PII_DOCUMENT_BUDGET_MS);
    await expect(first).resolves.toEqual(basicDetector.detectPII('anna@example.com'));
    await expect(queued).resolves.toEqual(basicDetector.detectPII('bob@example.com'));
    expect(worker.terminated).toBe(false);
    expect(get(webPIIDetectorState).fallbackReason).toBe('timeout');
    await tick(); worker.respond(0); await tick();
    expect(get(webPIIDetectorState).status).toBe('ready');
    expect(worker.messages.map(message => message.kind)).toEqual(['load']);
    const recovered = detectPIIForWeb('Amina'); await tick();
    worker.respond(1, { items: [{ label: 'GIVEN_NAME', original: 'Amina', start: 0, end: 5, confidence: 1 }] });
    expect((await recovered)[0].match).toBe('Amina');
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('releases hung document inference at the shared deadline and ignores late results until retry', async () => {
    vi.useFakeTimers();
    const context = createWebPIIDocumentScanContext();
    await vi.advanceTimersByTimeAsync(10_000);
    const first = detectPIIForWeb('Amina', {}, context);
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    await vi.advanceTimersByTimeAsync(1_500);
    worker.respond(1); await first;
    const second = detectPIIForWeb('anna@example.com', {}, context); await tick();
    await vi.advanceTimersByTimeAsync(WEB_PII_DOCUMENT_BUDGET_MS - 1_500 - 1);
    expect(worker.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(second).resolves.toEqual(basicDetector.detectPII('anna@example.com'));
    expect(worker.terminated).toBe(true);
    worker.respond(2); worker.onmessage?.({ data: { kind: 'progress', progress: 0.8 } });
    expect(get(webPIIDetectorState).status).toBe('error');
    await detectPIIForWeb('next', {}, { purpose: 'preview' });
    expect(FakeWorker.workers).toHaveLength(1);
    resetWebPIIDetector();
    const retry = detectPIIForWeb('new');
    const current = FakeWorker.workers[1];
    worker.respond(2); worker.onerror?.();
    await tick(); current.respond(0); await tick(); current.respond(1); await retry;
    expect(get(webPIIDetectorState).status).toBe('ready');
    expect(current.terminated).toBe(false);
  });


  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('uses basic protection for later document fields after the shared budget expires without restarting a healthy worker', async () => {
    vi.useFakeTimers();
    const context = createWebPIIDocumentScanContext();
    const first = detectPIIForWeb('Amina', {}, context);
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick(); worker.respond(1); await first;
    await vi.advanceTimersByTimeAsync(WEB_PII_DOCUMENT_BUDGET_MS);
    await expect(detectPIIForWeb('anna@example.com', {}, context)).resolves.toEqual(basicDetector.detectPII('anna@example.com'));
    expect(worker.messages.map(message => message.kind)).toEqual(['load', 'scan']);
    expect(worker.terminated).toBe(false);
    expect(get(webPIIDetectorState)).toMatchObject({ status: 'ready', fallbackReason: 'timeout' });
  });


  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('does not publish preview enhancement arriving after its deadline even before the timeout callback runs', async () => {
    vi.useFakeTimers();
    const scan = detectPIIForWeb('Amina anna@example.com', {}, { purpose: 'preview' });
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    vi.setSystemTime(Date.now() + WEB_PII_SCAN_BUDGET_MS + 1);
    const revisionBefore = get(webPIIDetectorState).enhancedRevision;
    worker.respond(1, { items: [{ label: 'GIVEN_NAME', original: 'Amina', start: 0, end: 5, confidence: 1 }] });
    await expect(scan).resolves.toEqual(basicDetector.detectPII('Amina anna@example.com'));
    // The model answered late, so it works: no 'unavailable' notice, and the late answer
    // reaches the composer's next check of the same text through the background result.
    expect(get(webPIIDetectorState).fallbackReason).toBe('partial');
    await tick(); await tick();
    expect(get(webPIIDetectorState).enhancedRevision).toBe((revisionBefore ?? 0) + 1);
    const again = await detectPIIForWeb('Amina anna@example.com', {}, { purpose: 'preview' });
    expect(again.map(match => match.match)).toEqual(['Amina', 'anna@example.com']);
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.local-bounded-inference
  it('marks a preview inference that stays silent past the stall limit as timed out', async () => {
    vi.useFakeTimers();
    const preview = detectPIIForWeb('Jonas Albrecht', {}, { purpose: 'preview' });
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    await vi.advanceTimersByTimeAsync(WEB_PII_SCAN_BUDGET_MS);
    await expect(preview).resolves.toEqual(basicDetector.detectPII('Jonas Albrecht'));
    expect(get(webPIIDetectorState).fallbackReason).toBe('partial');
    await vi.advanceTimersByTimeAsync(WEB_PII_PREVIEW_STALL_MS);
    expect(get(webPIIDetectorState).fallbackReason).toBe('timeout');
    expect(worker.terminated).toBe(false);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('a preview whose first window outlasts the budget on a loaded CPU-only model shows no unavailable notice and finishes later', async () => {
    vi.useFakeTimers();
    const text = 'My name is Lena Hoffmann, write to lena@example.org';
    const at = text.indexOf('Lena');
    const preview = detectPIIForWeb(text, {}, { purpose: 'preview' });
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    // The first inference after load runs past the 2.5 s preview budget: the timer fires mid-inference.
    await vi.advanceTimersByTimeAsync(WEB_PII_SCAN_BUDGET_MS);
    await expect(preview).resolves.toEqual(basicDetector.detectPII(text));
    expect(get(webPIIDetectorState)).toMatchObject({ status: 'ready', fallbackReason: 'partial' });
    const revisionBefore = get(webPIIDetectorState).enhancedRevision;
    worker.respond(1, { items: [{ label: 'GIVEN_NAME', original: 'Lena', start: at, end: at + 4, confidence: 1 },
      { label: 'SURNAME', original: 'Hoffmann', start: at + 5, end: at + 13, confidence: 1 }] });
    await tick(); await tick(); await tick();
    expect(get(webPIIDetectorState).enhancedRevision).toBe((revisionBefore ?? 0) + 1);
    await vi.advanceTimersByTimeAsync(WEB_PII_PREVIEW_STALL_MS);
    expect(get(webPIIDetectorState).fallbackReason).toBe('partial');
    const again = await detectPIIForWeb(text, {}, { purpose: 'preview' });
    expect(again.some(match => match.type === 'PERSON_NAME' && match.match.includes('Lena'))).toBe(true);
    expect(worker.terminated).toBe(false);
  });


  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.surface.semantic-parity
  it('supersedes the active loading preview so ready-state rescans never infer obsolete drafts', async () => {
    const old = detectPIIForWeb('obsolete draft', {}, { purpose: 'preview' });
    const current = detectPIIForWeb('Amina', {}, { purpose: 'preview' });
    await expect(old).resolves.toEqual([]);
    const worker = FakeWorker.workers[0];
    let refreshed: Promise<basicDetector.PIIMatch[]> | undefined;
    const unsubscribe = webPIIDetectorState.subscribe(state => {
      if (state.status === 'ready' && !refreshed) refreshed = detectPIIForWeb('Amina', {}, { purpose: 'preview' });
    });
    await tick(); worker.respond(0); await tick();
    await expect(current).resolves.toEqual([]);
    expect(worker.messages.map(message => message.text).filter(Boolean)).toEqual(['Amina']);
    worker.respond(1, { items: [{ label: 'GIVEN_NAME', original: 'Amina', start: 0, end: 5, confidence: 1 }] });
    expect((await refreshed!)[0].match).toBe('Amina');
    unsubscribe();
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('scans long text as overlapping windows and maps their offsets back to the full text', async () => {
    const words = Array.from({ length: 40 }, (_, i) => i === 20 ? 'Amina' : `wort${i}`);
    const text = words.join(' ');
    const windows = buildWebPIIWindows(text);
    const at = text.indexOf('Amina');
    const scan = detectPIIForWeb(text);
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    for (let index = 0; index < windows.length; index++) {
      const window = windows[index];
      expect(worker.messages[index + 1]).toMatchObject({ kind: 'scan', text: text.slice(window.start, window.end) });
      const contains = window.start <= at && window.end >= at + 'Amina'.length;
      // Both overlapping windows that contain the name report it; the merge must keep a single match.
      const items = contains ? [{ label: 'GIVEN_NAME', original: 'Amina', start: at - window.start, end: at - window.start + 5, confidence: 1 }] : [];
      worker.respond(index + 1, { items });
      await tick();
    }
    const matches = await scan;
    expect(matches.map(match => [match.type, match.match, match.startIndex])).toEqual([['PERSON_NAME', 'Amina', at]]);
    expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(windows.length);
    expect(get(webPIIDetectorState).fallbackReason).toBeUndefined();
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('keeps finished windows and skips the rest instead of discarding enhancement near the deadline', async () => {
    vi.useFakeTimers();
    const text = ['Hallo', 'Amina', ...Array.from({ length: 38 }, (_, i) => `wort${i}`)].join(' ');
    const scan = detectPIIForWeb(text, {}, { purpose: 'preview' });
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    await vi.advanceTimersByTimeAsync(1_000);
    worker.respond(1, { items: [{ label: 'GIVEN_NAME', original: 'Amina', start: 6, end: 11, confidence: 1 }] }); await tick();
    await vi.advanceTimersByTimeAsync(1_000);
    worker.respond(2); await tick();
    // 2s elapsed and a window takes ~1s: the third window cannot finish in the 2.5s preview budget,
    // so the preview result excludes it; it is only requested afterwards, by the background continuation.
    const matches = await scan;
    await tick();
    const windows = buildWebPIIWindows(text);
    const scans = worker.messages.filter(message => message.kind === 'scan');
    expect(scans).toHaveLength(3);
    expect(scans[2].text).toBe(text.slice(windows[2].start, windows[2].end));
    expect(matches.map(match => match.match)).toEqual(['Amina']);
    expect(worker.terminated).toBe(false);
    expect(get(webPIIDetectorState)).toMatchObject({ status: 'ready', fallbackReason: 'partial' });
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
  it('finishes the skipped windows in the background and shows their entity on the next check of the same text', async () => {
    vi.useFakeTimers();
    const text = ['Hallo', 'Amina', ...Array.from({ length: 38 }, (_, i) => `wort${i}`), 'Lena'].join(' ');
    const at = text.lastIndexOf('Lena');
    const windows = buildWebPIIWindows(text);
    const scan = detectPIIForWeb(text, {}, { purpose: 'preview' });
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    await vi.advanceTimersByTimeAsync(1_000);
    worker.respond(1, { items: [{ label: 'GIVEN_NAME', original: 'Amina', start: 6, end: 11, confidence: 1 }] }); await tick();
    await vi.advanceTimersByTimeAsync(1_000);
    worker.respond(2); await tick();
    expect((await scan).map(match => match.match)).toEqual(['Amina']);
    const revisionBefore = get(webPIIDetectorState).enhancedRevision;
    for (let index = 2; index < windows.length; index++) {
      await tick();
      const window = windows[index];
      const contains = window.start <= at && window.end >= at + 4;
      worker.respond(index + 1, { items: contains ? [{ label: 'GIVEN_NAME', original: 'Lena', start: at - window.start, end: at - window.start + 4, confidence: 1 }] : [] });
    }
    await tick(); await tick();
    expect(get(webPIIDetectorState).enhancedRevision).toBe((revisionBefore ?? 0) + 1);
    const again = await detectPIIForWeb(text, {}, { purpose: 'preview' });
    expect(again.map(match => match.match)).toEqual(['Amina', 'Lena']);
    expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(windows.length);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude
  it('discards the background result when the draft changed meanwhile', async () => {
    vi.useFakeTimers();
    const text = ['Hallo', 'Amina', ...Array.from({ length: 38 }, (_, i) => `wort${i}`), 'Lena'].join(' ');
    const windows = buildWebPIIWindows(text);
    const scan = detectPIIForWeb(text, {}, { purpose: 'preview' });
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    await vi.advanceTimersByTimeAsync(1_000);
    worker.respond(1); await tick();
    await vi.advanceTimersByTimeAsync(1_000);
    worker.respond(2); await tick();
    await scan;
    const revisionBefore = get(webPIIDetectorState).enhancedRevision;
    // The test ends with this preview still pending; the next reset rejects it, which is expected.
    detectPIIForWeb('Changed draft anna@example.com', {}, { purpose: 'preview' }).catch(() => undefined);
    await tick();
    await tick();
    // Only the first background window is in flight; its answer arrives after the text changed.
    expect(worker.messages[3].text).toBe(text.slice(windows[2].start, windows[2].end));
    worker.respond(3); await tick(); await tick();
    expect(get(webPIIDetectorState).enhancedRevision).toBe(revisionBefore);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('scans documents beyond the typed-text size limit with the model under a larger shared budget', async () => {
    const text = `Amina ${Array.from({ length: 400 }, (_, i) => `wort${i}`).join(' ')}`;
    expect(text.length).toBeGreaterThan(WEB_PII_MAX_ENHANCED_CHARS);
    const context = createWebPIIDocumentScanContext();
    const scan = detectPIIForWeb(text, {}, context);
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    const windows = buildWebPIIWindows(text);
    for (let index = 0; index < windows.length; index++) {
      const window = windows[index];
      const items = window.start === 0 ? [{ label: 'GIVEN_NAME', original: 'Amina', start: 0, end: 5, confidence: 1 }] : [];
      worker.respond(index + 1, { items });
      await tick();
    }
    const matches = await scan;
    expect(matches.map(match => match.match)).toEqual(['Amina']);
    expect(worker.messages.filter(message => message.kind === 'scan')).toHaveLength(windows.length);
    expect(get(webPIIDetectorState).fallbackReason).toBeUndefined();
    expect(context.deadline! - Date.now()).toBeGreaterThan(WEB_PII_SCAN_BUDGET_MS);
  });

  // contract-test: supporting surface=gui.web assertions=pii.web.local-bounded-inference
  it('flags a preview that ran out of its budget so the composer can finish the check in the background', async () => {
    vi.useFakeTimers();
    const context: { purpose: 'preview'; budgetExceeded?: boolean } = { purpose: 'preview' };
    const preview = detectPIIForWeb('Jonas Albrecht', {}, context);
    await vi.advanceTimersByTimeAsync(WEB_PII_SCAN_BUDGET_MS);
    await expect(preview).resolves.toEqual(basicDetector.detectPII('Jonas Albrecht'));
    expect(context.budgetExceeded).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('a send waits for a slow model past the preview budget and returns the names it finds', async () => {
    vi.useFakeTimers();
    const text = 'Speakers: me and Jonas Albrecht (jonas@example.org)';
    const at = text.indexOf('Jonas Albrecht');
    const send = detectPIIForWeb(text, {}, createWebPIIScanContext());
    const worker = FakeWorker.workers[0];
    // A CPU-only browser: the model loads and infers far slower than the 2.5 s preview budget.
    await vi.advanceTimersByTimeAsync(WEB_PII_SCAN_BUDGET_MS * 4);
    worker.respond(0); await tick();
    await vi.advanceTimersByTimeAsync(WEB_PII_SCAN_BUDGET_MS * 3);
    const windows = buildWebPIIWindows(text);
    for (let index = 0; index < windows.length; index++) {
      const window = windows[index];
      const contains = window.start <= at && window.end >= at + 14;
      worker.respond(index + 1, { items: contains ? [{ label: 'GIVEN_NAME', original: 'Jonas', start: at - window.start, end: at - window.start + 5, confidence: 1 },
        { label: 'SURNAME', original: 'Albrecht', start: at - window.start + 6, end: at - window.start + 14, confidence: 1 }] : [] });
      await tick();
    }
    const matches = await send;
    expect(matches.map(match => match.match)).toEqual(expect.arrayContaining(['jonas@example.org']));
    expect(matches.some(match => match.type === 'PERSON_NAME' && match.match.includes('Jonas'))).toBe(true);
    expect(worker.terminated).toBe(false);
    expect(get(webPIIDetectorState).fallbackReason).toBeUndefined();
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('a send rejects instead of returning basic-only matches when the model fails', async () => {
    const send = detectPIIForWeb('Jonas Albrecht jonas@example.org', {}, createWebPIIScanContext());
    const rejected = expect(send).rejects.toThrow();
    await tick(); FakeWorker.workers[0].respond(0, { error: true });
    await rejected;
    expect(get(webPIIDetectorState).status).toBe('error');
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('a new send retries a failed detector once and rejects when it fails again', async () => {
    const failed = detectPIIForWeb('Jonas', {}, { purpose: 'preview' });
    await tick(); FakeWorker.workers[0].respond(0, { error: true });
    await expect(failed).resolves.toEqual(basicDetector.detectPII('Jonas'));
    const context = createWebPIIScanContext();
    const send = detectPIIForWeb('Jonas', {}, context);
    const rejected = expect(send).rejects.toThrow();
    expect(FakeWorker.workers).toHaveLength(2);
    await tick(); FakeWorker.workers[1].respond(0, { error: true });
    await rejected;
    // The same send does not loop: its later fields reject without a third worker.
    await expect(detectPIIForWeb('anna@example.com', {}, context)).rejects.toThrow();
    expect(FakeWorker.workers).toHaveLength(2);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('a slow preview stops waiting without unloading the model the next send needs', async () => {
    vi.useFakeTimers();
    const preview = detectPIIForWeb('Jonas', {}, { purpose: 'preview' });
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    await vi.advanceTimersByTimeAsync(WEB_PII_SCAN_BUDGET_MS);
    await expect(preview).resolves.toEqual(basicDetector.detectPII('Jonas'));
    expect(worker.terminated).toBe(false);
    worker.respond(1); await tick();
    const send = detectPIIForWeb('Jonas', {}, createWebPIIScanContext()); await tick();
    worker.respond(2, { items: [{ label: 'GIVEN_NAME', original: 'Jonas', start: 0, end: 5, confidence: 1 }] });
    expect((await send)[0].match).toBe('Jonas');
    expect(FakeWorker.workers).toHaveLength(1);
  });

  // contract-test: supporting surface=gui.web assertions=pii.composer.detect-redact-exclude,pii.web.local-bounded-inference
  it('a send longer than the preview limit is still scanned by the model', async () => {
    const text = `Jonas ${Array.from({ length: 400 }, (_, i) => `wort${i}`).join(' ')}`;
    expect(text.length).toBeGreaterThan(WEB_PII_MAX_ENHANCED_CHARS);
    const send = detectPIIForWeb(text, {}, createWebPIIScanContext());
    const worker = FakeWorker.workers[0];
    await tick(); worker.respond(0); await tick();
    const windows = buildWebPIIWindows(text);
    for (let index = 0; index < windows.length; index++) {
      worker.respond(index + 1, { items: index === 0 ? [{ label: 'GIVEN_NAME', original: 'Jonas', start: 0, end: 5, confidence: 1 }] : [] });
      await tick();
    }
    expect((await send).map(match => match.match)).toEqual(['Jonas']);
    expect(get(webPIIDetectorState).fallbackReason).toBeUndefined();
  });

});
