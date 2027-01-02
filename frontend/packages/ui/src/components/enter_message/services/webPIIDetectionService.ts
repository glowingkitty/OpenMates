/** Local model detector. Input/results exist only in worker/page memory. */
import { currentWebPIIModelLabels } from './webPIIModelLabels';
import { get, writable } from 'svelte/store';
import { personalDataStore } from '../../../stores/personalDataStore';
import { detectPII, type PIIDetectionOptions, type PIIMatch } from './piiDetectionService';
import { mergeWebPIIMatches, type WebPIIEntity } from './webPIIMatches';
import { createWebPIINetworkBroker, type WebPIIBrokerFailure } from './webPIINetworkBroker';
import { buildWebPIIWindows, mergeWebPIIWindowEntities } from './webPIIWindows';

export const WEB_PII_ASSET_BASE = '/pii-runtime/redact-4.1.0-litert-2.6.0/';
// Composer previews only: a preview that misses this budget keeps the basic
// highlights. A send never uses it: the message waits for the model and is not
// sent when the model fails (owner decision 2026-11-20, TASK-6594).
export const WEB_PII_SCAN_BUDGET_MS = 2_500;
// A preview that ran out of its budget while the loaded model was still inferring
// is only slow (CPU-only browsers need several seconds for the first window). It
// counts as stalled, with the "unavailable" notice, only when the model then stays
// silent for this long.
export const WEB_PII_PREVIEW_STALL_MS = 10_000;
// The SDK uses 256-token windows. Keep enhancement limited to short inputs;
// 2,048 UTF-16 code units is roughly two windows of typical prose, not a token
// guarantee. Token-dense text is additionally bounded by the shared deadline.
export const WEB_PII_MAX_ENHANCED_CHARS = 2_048;
// Pasted/attached documents are scanned in the same overlapping windows as typed
// text, but with a larger budget (about 70 windows, ~550 words, at ~0.4 s each on
// a loaded host). Text past the budget keeps the basic detector's result.
export const WEB_PII_DOCUMENT_BUDGET_MS = 30_000;
export const WEB_PII_MAX_DOCUMENT_CHARS = 200_000;
export interface WebPIIScanContext { supersedable?: boolean; purpose?: 'preview' | 'send' | 'document'; deadline?: number; enhancedEnabled?: boolean; failureRetried?: boolean; budgetExceeded?: boolean }
/** A bounded scan ran out of time; the caller may refine in the background. */
/** A queued typing-time scan was dropped because newer text replaced it before it ran. */
// figma-visual-proof: not-required (scan queue scheduling only, nothing visible changes)
export class WebPIISupersededError extends Error { constructor() { super('Private data scan superseded by newer text'); this.name = 'WebPIISupersededError'; } }
/** A settings, account or retry reset dropped this scan; the caller scans the current text again. */
export class WebPIIResetError extends Error { constructor() { super('Private data detection was reset'); this.name = 'WebPIIResetError'; } }
export class WebPIIBudgetError extends Error { constructor() { super('Enhanced private data detection exceeded its time budget'); } }
/** One captured send: every text field waits for the model, without a time budget. */
export function createWebPIIScanContext(): WebPIIScanContext { return { purpose: 'send', enhancedEnabled: isWebPIIModelEnabled() }; }
/** One budget for every text field of a pasted or attached document. */
export function createWebPIIDocumentScanContext(): WebPIIScanContext { return { purpose: 'document', enhancedEnabled: isWebPIIModelEnabled() }; }
export interface WebPIIDetectorState { status: 'disabled' | 'loading' | 'ready' | 'error'; progress?: number; fallbackReason?: 'size' | 'timeout' | 'partial'; enhancedRevision?: number; failureCode?: WebPIIBrokerFailure }
const state = writable<WebPIIDetectorState>({ status: 'disabled' });
export const webPIIDetectorState = { subscribe: state.subscribe };

export function isWebPIIModelSupported(): boolean {
  return typeof window !== 'undefined' &&
    ['openmates.org', 'app.openmates.org', 'app.dev.openmates.org', 'localhost', '127.0.0.1'].includes(window.location.hostname);
}

export function isWebPIIModelEnabled(): boolean {
  if (!isWebPIIModelSupported()) return false;
  installPreferenceLifecycle();
  const settings = get(personalDataStore.settings);
  return get(personalDataStore.enhancementReady) && settings.masterEnabled;
}

let worker: Worker | undefined;
let broker: ReturnType<typeof createWebPIINetworkBroker> | undefined;
let brokerReady: Promise<void> | undefined;
let ready: Promise<void> | undefined;
let requestId = 0;
let generation = 0;
let failure: Error | undefined;
type Pending = { resolve: (value: WebPIIEntity[]) => void; reject: (reason: Error) => void; timer: ReturnType<typeof setTimeout> };
const pending = new Map<number, Pending>();

let preferenceLifecycleInstalled = false;
let previousPreferenceState: string | undefined;
function synchronizePreferences(): void {
  const settings = get(personalDataStore.settings);
  const current = JSON.stringify([settings.masterEnabled, true,
    get(personalDataStore.enhancementReady)]);
  const changed = previousPreferenceState !== undefined && previousPreferenceState !== current;
  // Publish the authority first: reset notifications can synchronously read it.
  previousPreferenceState = current;
  if (changed) resetWebPIIDetector();
}
function installPreferenceLifecycle(): void {
  if (!preferenceLifecycleInstalled) {
    preferenceLifecycleInstalled = true;
    personalDataStore.settings.subscribe(synchronizePreferences);
    personalDataStore.enhancementReady.subscribe(synchronizePreferences);
  }
  // A composer subscriber may run before ours in Svelte's subscriber queue.
  // Synchronize before it starts work so our later callback cannot reset the
  // worker that it has just created for this same preference transition.
  synchronizePreferences();
}

/**
 * What the model said about windows that were scanned before their text was needed, by the labels it
 * was asked for and the exact words. In memory only; gone with every reset.
 */
const scannedAhead = new Map<string, Promise<WebPIIEntity[]>>();
/** Windows kept: about 3,000 words. */
const MOST_AHEAD = 400;
const aheadKey = (words: string, labels: string[]): string => JSON.stringify([labels, words]);

function failWorker(expectedGeneration = generation, failureCode?: WebPIIBrokerFailure): void {
  if (expectedGeneration !== generation) return;
  const error = new Error('Enhanced private data detection is unavailable. Basic protection remains active.');
  console.warn('[webPII] Local model stopped; pattern check continues.', failureCode ?? '');
  failure = error;
  broker?.dispose(); broker = undefined; brokerReady = undefined;
  worker?.terminate(); worker = undefined; ready = undefined;
  scannedAhead.clear();
  for (const scan of queue.splice(0)) scan.reject(error);
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
  pending.clear();
  state.set({ status: 'error', ...(failureCode ? { failureCode } : {}) });
}

function getWorker(): Worker {
  if (worker) return worker;
  // A classic worker is required by LiteRT's documented importScripts loader.
  worker = new Worker(`${WEB_PII_ASSET_BASE}worker.js`, { name: 'openmates-private-data' });
  const workerGeneration = generation;
  const target = worker;
  broker = createWebPIINetworkBroker(worker, { onViolation: code => {
    if (worker === target) failWorker(workerGeneration, code);
  } });
  brokerReady = broker.initialize();
  // Initialization can fail before a load request attaches its continuation.
  void brokerReady.catch(() => { if (worker === target) failWorker(workerGeneration); });
  worker.onerror = event => { event?.preventDefault(); failWorker(workerGeneration); };
  worker.onmessageerror = () => failWorker(workerGeneration);
  worker.onmessage = ({ data }) => {
    if (workerGeneration !== generation || worker !== target) return;
    if (broker?.handleMessage(data)) return;
    if (data?.kind === 'progress') {
      state.set({ status: 'loading', progress: typeof data.progress === 'number' && Number.isFinite(data.progress) ? data.progress : undefined }); return;
    }
    if (!data || typeof data !== 'object') return;
    const item = pending.get(data.id);
    if (!item) return;
    clearTimeout(item.timer); pending.delete(data.id);
    lastAnswerAt = Date.now();
    if (data.error) { item.reject(new Error('Enhanced private data detection is unavailable. Basic protection remains active.')); failWorker(workerGeneration); }
    else item.resolve(data.items ?? []);
  };
  return worker;
}

// Time of the worker's latest answer; tells a slow preview inference from a stalled one.
let lastAnswerAt = 0;

/** Marks the model stalled when an inference still in flight stays unanswered past the stall limit. */
function watchPreviewStall(watchGeneration: number): void {
  const armedAt = Date.now();
  setTimeout(() => {
    if (watchGeneration !== generation || lastAnswerAt >= armedAt || pending.size === 0) return;
    state.set({ ...get(state), fallbackReason: 'timeout' });
  }, WEB_PII_PREVIEW_STALL_MS);
}

function request(kind: 'load' | 'scan', text?: string, labels?: string[]): Promise<WebPIIEntity[]> {
  const requestGeneration = generation;
  return new Promise((resolve, reject) => {
    try {
      if (failure) throw failure;
      const target = getWorker();
      const id = ++requestId;
      pending.set(id, { resolve, reject, timer: setTimeout(() => failWorker(requestGeneration), kind === 'load' ? 180_000 : 60_000) });
      void brokerReady!.then(() => {
        if (requestGeneration === generation && worker === target && !failure && isWebPIIModelEnabled()) {
          target.postMessage({ id, kind, ...(text === undefined ? {} : { text, labels: labels ?? currentWebPIIModelLabels() }) });
        }
      }).catch((error: unknown) => {
        console.error('[webPII] Scan could not be handed to the detector:', (error as Error)?.name ?? 'unknown');
        failWorker(requestGeneration);
      });
    } catch (error) {
      console.error('[webPII] Detector could not start:', (error as Error)?.name ?? 'unknown');
      failWorker(requestGeneration);
      reject(new Error('The private data detector could not start.'));
    }
  });
}

export async function preloadWebPIIDetector(): Promise<void> {
  if (!isWebPIIModelEnabled()) { state.set({ status: 'disabled' }); return; }
  if (failure) throw failure;
  if (!ready) {
    const loadGeneration = generation;
    state.set({ status: 'loading' });
    ready = request('load').then(() => { if (generation === loadGeneration && !failure) state.set({ status: 'ready' }); }).catch(error => { if (generation === loadGeneration) ready = undefined; throw error; });
    // Hydration can cancel this shared promise before an async caller adopts
    // it (including Zone-instrumented callers). Awaiters still get its error.
    void ready.catch(() => {});
  }
  return ready;
}

interface Scan { supersedable?: boolean; text: string; options: PIIDetectionOptions; purpose: 'preview' | 'send' | 'document'; deadline: number; phase: 'queued' | 'loading' | 'inference' | 'done'; resolve: (matches: PIIMatch[]) => void; reject: (error: Error) => void }
function isScanDone(scan: Scan): boolean { return scan.phase === 'done'; }
function expireScan(scan: Scan, reason: 'timeout' | 'partial' = 'timeout'): boolean {
  if (Date.now() < scan.deadline) return false;
  // Diagnostic without content: which scan ran out of time, and why.
  console.warn('[webPII] Scan stopped at its time limit:', scan.purpose, reason, scan.text.length);
  state.set({ ...get(state), fallbackReason: reason });
  scan.reject(new WebPIIBudgetError());
  return true;
}
/**
 * A 'partial' preview proves the model works (some windows finished), so the
 * composer shows no 'unavailable' notice for it; only 'timeout'/'error' do.
 * Scan overlapping windows one at a time (see webPIIWindows.ts). Stops before a
 * window that would not finish inside the deadline, so slow devices keep the
 * entities of the finished windows instead of losing the whole enhanced scan
 * (and its loaded model) to the deadline timer.
 */
async function scanWindows(scan: Scan, scanGeneration: number): Promise<{ entities: WebPIIEntity[]; windowsDone: number; continued: boolean }> {
  const windows = import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
    ? await (await import('./rustComposerPII')).rustBuildWebPIIWindows(scan.text)
    : buildWebPIIWindows(scan.text);
  const found: WebPIIEntity[] = [];
  let slowestMs = 0;
  let windowsDone = 0;
  let continued = false;
  for (const window of windows) {
    if (windowsDone > 0 && Date.now() + slowestMs * 1.25 >= scan.deadline) {
      state.set({ ...get(state), fallbackReason: 'partial' });
      if (scan.purpose === 'preview') { continued = true; void continueInBackground(scan.text, windows.slice(windowsDone), found, scanGeneration); }
      break;
    }
    const startedAt = Date.now();
    const words = scan.text.slice(window.start, window.end);
    const items = await (scannedAhead.get(aheadKey(words, currentWebPIIModelLabels())) ?? request('scan', words));
    if (scanGeneration !== generation) break;
    if (Date.now() >= scan.deadline) {
      if (windowsDone === 0 && scan.purpose === 'preview') {
        // The model answered, only after the preview budget (a slow first inference
        // without WebGPU). This preview keeps its basic result; the answer and the
        // remaining windows finish in the background like a 'partial' preview.
        const late = items.map(item => ({ ...item, start: item.start + window.start, end: item.end + window.start }));
        continued = true;
        void continueInBackground(scan.text, windows.slice(1), late, scanGeneration);
      } else if (windowsDone > 0) {
        state.set({ ...get(state), fallbackReason: 'partial' });
        if (scan.purpose === 'preview') { continued = true; void continueInBackground(scan.text, windows.slice(windowsDone), found, scanGeneration); }
      }
      break;
    }
    slowestMs = Math.max(slowestMs, Date.now() - startedAt);
    windowsDone++;
    for (const item of items) found.push({ ...item, start: item.start + window.start, end: item.end + window.start });
  }
  const entities = import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
    ? await (await import('./rustComposerPII')).rustMergeWebPIIWindowEntities(found)
    : mergeWebPIIWindowEntities(found);
  return { entities, windowsDone, continued };
}

/** Entities of a partly or fully scanned preview text; reused when the composer rechecks the same text. */
let fullPreviewScan: { text: string; entities: WebPIIEntity[] } | undefined;
let backgroundToken = 0;
async function mergeEntities(entities: WebPIIEntity[]): Promise<WebPIIEntity[]> {
  return import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
    ? (await import('./rustComposerPII')).rustMergeWebPIIWindowEntities(entities)
    : mergeWebPIIWindowEntities(entities);
}
/**
 * After a 'partial' preview the remaining windows keep running (no new deadline;
 * a send has none either). A newer preview text or a reset bumps the token or
 * generation and the result is discarded. A finished scan bumps enhancedRevision
 * so the composer rechecks the unchanged draft against the cached entities.
 */
async function continueInBackground(text: string, rest: { start: number; end: number }[], done: WebPIIEntity[], scanGeneration: number): Promise<void> {
  const token = ++backgroundToken;
  const found = [...done];
  fullPreviewScan = { text, entities: await mergeEntities(done) };
  const stale = () => {
    if (token === backgroundToken && scanGeneration === generation) return false;
    // Diagnostic without content: a newer preview or a reset replaced this background scan.
    console.info('[webPII] Background scan replaced:', token !== backgroundToken ? 'newer preview' : 'reset', found.length);
    return true;
  };
  try {
    console.info('[webPII] Background scan started; windows left:', rest.length);
    for (const window of rest) {
      if (stale()) return;
      const items = await request('scan', text.slice(window.start, window.end));
      if (stale()) return;
      for (const item of items) found.push({ ...item, start: item.start + window.start, end: item.end + window.start });
    }
    const entities = await mergeEntities(found);
    if (stale()) return;
    fullPreviewScan = { text, entities };
    console.info('[webPII] Background scan finished; entities:', entities.length);
    state.set({ ...get(state), enhancedRevision: (get(state).enhancedRevision ?? 0) + 1 });
  } catch { /* the worker failure already set the error state and its notice */ }
}

const queue: Scan[] = [];
let scanning = false;
let activeScan: Scan | undefined;

let aheadNext: { whole: string[]; growing: string } | undefined;
let aheadRuns = false;
/**
 * Scans text that will soon be checked in full, while it is still being written: all of `whole`, and
 * the windows of `growing` that more words at its end cannot change (all but the last). A full check
 * still looks at every window and takes these answers for exactly the same words. Works only while the
 * loaded model has nothing else to do, one window at a time, and goes on with the newest text.
 */
export async function checkWindowsAhead(whole: string[], growing: string): Promise<void> {
  aheadNext = { whole, growing };
  if (aheadRuns) return;
  aheadRuns = true;
  // A reset (sign-out, another account, protection off) ends this for good, even if a new model is ready at once.
  const mine = generation;
  const idle = () => mine === generation && isWebPIIModelEnabled() && get(state).status === 'ready' && !failure && !activeScan && queue.length === 0;
  try {
    while (aheadNext && idle()) {
      const { whole, growing } = aheadNext;
      aheadNext = undefined;
      const windows: string[] = [];
      for (const text of [...whole, growing]) {
        if (!text) continue;
        const cut = import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
          ? await (await import('./rustComposerPII')).rustBuildWebPIIWindows(text)
          : buildWebPIIWindows(text);
        for (const { start, end } of text === growing ? cut.slice(0, -1) : cut) windows.push(text.slice(start, end));
      }
      for (const words of windows) {
        if (aheadNext || !idle()) break;
        const labels = currentWebPIIModelLabels();
        const key = aheadKey(words, labels);
        if (scannedAhead.has(key)) continue;
        const answer = request('scan', words, labels);
        scannedAhead.set(key, answer);
        if (scannedAhead.size > MOST_AHEAD) scannedAhead.delete([...scannedAhead.keys()][0]);
        await answer;
      }
    }
  } catch {
    // The model stopped or was reset, which also emptied what was scanned; the full check starts it again.
  } finally { aheadRuns = false; aheadNext = undefined; }
}
async function drain(): Promise<void> {
  if (scanning) return;
  scanning = true;
  try {
    while (queue.length) {
      const scan = queue.shift()!;
      activeScan = scan;
      const scanGeneration = generation;
      try {
        scan.phase = 'loading';
        await preloadWebPIIDetector();
        if (isScanDone(scan)) continue;
        if (scanGeneration !== generation) throw new WebPIIResetError();
        if (expireScan(scan)) continue;
        scan.phase = 'inference';
        const { entities, windowsDone, continued } = await scanWindows(scan, scanGeneration);
        if (scanGeneration !== generation) throw new WebPIIResetError();
        // Nothing arrived in time: basic result for this scan. A preview whose late answer
        // continues in the background is 'partial' (the model works), not 'timeout'.
        if (windowsDone === 0 && expireScan(scan, continued ? 'partial' : 'timeout')) continue;
        scan.resolve(import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
          ? await (await import('./rustComposerPII')).rustMergeWebPIIMatches(scan.text, entities, scan.options)
          : mergeWebPIIMatches(scan.text, entities, scan.options));
      } catch (error) {
        // Invalid model output is an enhanced-detector failure too. Keep the
        // error state until explicit retry; callers retain their basic result.
        if (scanGeneration === generation) failWorker(scanGeneration);
        scan.reject(error instanceof Error ? error : new Error('Private data detection failed'));
      }
    }
  } finally { activeScan = undefined; scanning = false; }
}

export async function detectPIIForWeb(text: string, options: PIIDetectionOptions = {}, context: WebPIIScanContext = {}): Promise<PIIMatch[]> {
  if (!isWebPIIModelSupported()) {
    return import.meta.env.VITE_OPENMATES_RUST_CORE === "1" ? (await import('./rustComposerPII')).rustDetectPII(text, options) : detectPII(text, options);
  }
  const enhancementEnabled = isWebPIIModelEnabled();
  context.enhancedEnabled ??= enhancementEnabled;
  if (!text) return [];
  const purpose = context.purpose ?? 'send';
  const isSend = purpose === 'send';
  // A new send is the user's retry after a failed detector: start it once more.
  if (isSend && failure && enhancementEnabled && context.enhancedEnabled && !context.failureRetried) {
    context.failureRetried = true;
    resetWebPIIDetector();
  }
  const operationGeneration = generation;
  const snapshot: PIIDetectionOptions = {
    excludedIds: options.excludedIds ? new Set(options.excludedIds) : undefined,
    disabledCategories: options.disabledCategories ? new Set(options.disabledCategories) : undefined,
    personalDataEntries: options.personalDataEntries?.map(entry => ({ ...entry, additionalTexts: entry.additionalTexts ? [...entry.additionalTexts] : undefined })),
    neverFlag: options.neverFlag ? [...options.neverFlag] : undefined,
    knownPeopleStayVisible: options.knownPeopleStayVisible,
  };
  // Capture the complete existing detector result with the same options before
  // asynchronous model work. If basic detection itself fails, propagate it.
  const basic = import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
    ? await (await import('./rustComposerPII')).rustMergeWebPIIMatches(text, [], snapshot)
    : mergeWebPIIMatches(text, [], snapshot);
  if (!context.enhancedEnabled || !enhancementEnabled) return basic;
  // Supersede obsolete previews before inference starts; sends are never dropped.
  if (purpose === 'preview') {
    if (fullPreviewScan?.text === text) {
      const cached = fullPreviewScan.entities;
      return import.meta.env.VITE_OPENMATES_RUST_CORE === "1"
        ? (await import('./rustComposerPII')).rustMergeWebPIIMatches(text, cached, snapshot)
        : mergeWebPIIMatches(text, cached, snapshot);
    }
    backgroundToken++;
    if (activeScan?.purpose === 'preview' && activeScan.phase === 'loading') activeScan.resolve([]);
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].purpose === 'preview') queue.splice(i, 1)[0].resolve([]);
  }
  // A send never falls back to basic-only matches: names and addresses would
  // leave unprotected. Its caller blocks the send and offers a retry instead.
  if (failure) { if (isSend) throw failure; return basic; }
  const isDocument = purpose === 'document';
  if (text.length > (isPreview(purpose) ? WEB_PII_MAX_ENHANCED_CHARS : WEB_PII_MAX_DOCUMENT_CHARS)) {
    if (isSend) throw new Error('The message is too long for the private data check.');
    state.set({ ...get(state), fallbackReason: 'size' });
    return basic;
  }
  context.deadline ??= isSend ? Number.POSITIVE_INFINITY
    : Date.now() + (isDocument ? WEB_PII_DOCUMENT_BUDGET_MS : WEB_PII_SCAN_BUDGET_MS);
  const remaining = context.deadline - Date.now();
  if (remaining <= 0) {
    state.set({ ...get(state), fallbackReason: 'timeout' });
    context.budgetExceeded = true;
    return basic;
  }
  if (queue.length >= 32) {
    state.set({ status: 'error' });
    if (isSend) throw new Error('Private data detection is busy.');
    return basic;
  }
  try {
    const matches = await new Promise<PIIMatch[]>((resolve, reject) => {
      const scan: Scan = {
        text, options: snapshot, purpose, supersedable: context.supersedable, deadline: context.deadline!, phase: 'queued',
        resolve(matches) { clearTimeout(timer); scan.phase = 'done'; resolve(matches); },
        reject(error) { clearTimeout(timer); scan.phase = 'done'; reject(error); },
      };
      // A send has no deadline; the worker's own request timers still end a hung model.
      const timer = Number.isFinite(remaining) ? setTimeout(() => {
        if (scan.phase === 'done' || operationGeneration !== generation) return;
        // Loading may be a slow first download: let it finish in the background.
        // Running document inference must release its worker and model memory. A
        // slow preview only stops waiting: the send right after it needs that model.
        if (scan.phase === 'inference' && purpose !== 'preview') failWorker(operationGeneration);
        else {
          const index = queue.indexOf(scan);
          if (index !== -1) queue.splice(index, 1);
          // A preview already running on a loaded model is only slow (CPU inference):
          // its answer still arrives and finishes in the background, so no 'unavailable'
          // notice unless the model then stays silent past the stall limit.
          const slowInference = scan.phase === 'inference' && purpose === 'preview';
          state.set({ ...get(state), fallbackReason: slowInference ? 'partial' : 'timeout' });
          if (slowInference) watchPreviewStall(operationGeneration);
        }
        scan.reject(new WebPIIBudgetError());
      }, remaining) : undefined;
      // Typing-time prewarm scans: only the latest text matters. Drop older queued
      // ones (a running one may finish); click-time scans are never supersedable.
      if (scan.supersedable) {
        for (let i = queue.length - 1; i >= 0; i--) {
          if (queue[i].supersedable) queue.splice(i, 1)[0].reject(new WebPIISupersededError());
        }
      }
      queue.push(scan);
      void drain();
    });
    if (operationGeneration !== generation) throw new WebPIIResetError();
    return matches;
  } catch (error) {
    // Logout, disabling protection and reset/retry invalidate ownership. Never
    // turn cancelled work into a successful fallback from an obsolete request.
    if (operationGeneration !== generation || isSend) throw error;
    if (error instanceof WebPIIBudgetError) context.budgetExceeded = true;
    return basic;
  }
}

function isPreview(purpose: 'preview' | 'send' | 'document'): boolean { return purpose === 'preview'; }

/** Settings disable/retry destroys all model and request memory. Asset cache stays. */
export function resetWebPIIDetector(): void {
  // Diagnostic without content: a reset drops running scans, so it must be visible in logs.
  console.info('[webPII] Detector reset; running scans:', pending.size + queue.length);
  generation++; failure = undefined; fullPreviewScan = undefined;
  scannedAhead.clear();
  broker?.dispose(); broker = undefined; brokerReady = undefined;
  worker?.terminate(); worker = undefined; ready = undefined;
  const error = new WebPIIResetError();
  for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
  pending.clear();
  for (const scan of queue.splice(0)) scan.reject(error);
  state.set({ status: 'disabled' });
}
