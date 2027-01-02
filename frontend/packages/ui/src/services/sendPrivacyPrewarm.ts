/**
 * Page glue that readies the send privacy receipt and the local PII scan while the
 * user types. All decisions (validity window, invalidation, scan reuse) are made by
 * the Rust `sendPrep` unit (web_send_prep/send_privacy_prewarm.rs); this file only
 * wires composer events to it. Without the Rust core nothing is prewarmed.
 */
import type { PrivacySendReceipt } from './preparedPrivacyForSend';
import type { PrewarmReceiptDecision } from './rustCore/send/sendPrepProtocol';

const REFRESH_TIMER_MS = 20_000;
type Phase = (phase: string) => void;
interface ReceiptSlot { promise: Promise<PrivacySendReceipt | null>; timer: ReturnType<typeof setTimeout> }
interface ScanSlot { text: string; policy: string; result: Promise<unknown> }

let receiptSlot: ReceiptSlot | null = null;
let scanSlot: ScanSlot | null = null;
const enabled = () => import.meta.env.VITE_OPENMATES_RUST_CORE === '1';

function discardReceipt(): void {
  if (receiptSlot) clearTimeout(receiptSlot.timer);
  receiptSlot = null;
}

/** Composer text became non-empty (`true`) or empty (`false`). */
export function composerTextPresence(hasText: boolean): void {
  if (!enabled()) return;
  if (!hasText) { discardReceipt(); scanSlot = null; return; }
  if (receiptSlot) return;
  const promise = import('./preparedPrivacyForSend')
    .then(({ beginPersonalPrivacyForFocusedSend }) => beginPersonalPrivacyForFocusedSend())
    .catch(() => null);
  // Drop an aging receipt; the next keystroke requests a new one. An idle draft
  // therefore causes no further requests, and Send requests one fresh as before.
  const timer = setTimeout(() => { receiptSlot = null; }, REFRESH_TIMER_MS);
  receiptSlot = { promise, timer };
}

/**
 * Send was pressed: request this send's receipt now, beside the local preparation. One
 * that was requested earlier is dropped, so the settings are never older than the press.
 */
export function requestReceiptAtSend(): void {
  discardReceipt();
  composerTextPresence(true);
}

/**
 * Hand the receipt requested while the user typed to the focused Project send that
 * starts now. The sender still checks it like any early receipt and requests a
 * fresh one when it is no longer valid.
 */
export function claimPrewarmedReceipt(): Promise<PrivacySendReceipt | null> | null {
  const slot = receiptSlot;
  discardReceipt();
  return slot?.promise ?? null;
}

/** One-use: the prewarmed receipt if Rust accepts it now, else null (caller requests a fresh one). */
export async function takePrewarmedReceipt(recordPhase: Phase): Promise<PrivacySendReceipt | null> {
  const slot = receiptSlot;
  discardReceipt();
  if (!slot) return null;
  const receipt = await slot.promise;
  if (!receipt) { recordPhase('privacy_prewarm_missed'); return null; }
  const [{ privacyReceiptFacts }, { sendPrepCall }] = await Promise.all([
    import('./preparedPrivacyForSend'), import('./rustCore/send/sendPrepUnitClient'),
  ]);
  const answer = await sendPrepCall('privacyPrewarm', { op: 'receipt', ...privacyReceiptFacts(receipt) });
  const decision: PrewarmReceiptDecision = answer.decision ?? 'miss';
  recordPhase(decision === 'reuse' ? 'privacy_prewarm_reused'
    : decision === 'refresh' ? 'privacy_prewarm_refreshed' : 'privacy_prewarm_missed');
  return decision === 'reuse' ? receipt : null;
}

/** Remember the scan of the exact text under the policy it ran with. */
export function registerPrewarmedScan(entry: ScanSlot): void {
  if (enabled()) scanSlot = entry;
}

/**
 * The prewarmed scan result when Rust confirms identical text and policy, leaving it
 * registered so the send that follows takes the same result (one scan per text).
 */
export async function peekPrewarmedScan<T>(finalText: string, finalPolicy: string): Promise<Promise<T> | null> {
  const slot = scanSlot;
  if (!slot) return null;
  const { sendPrepCall } = await import('./rustCore/send/sendPrepUnitClient');
  const answer = await sendPrepCall('privacyPrewarm', {
    op: 'scan', prewarmedText: slot.text, finalText, prewarmedPolicy: slot.policy, finalPolicy,
  });
  return answer.reuse === true && scanSlot === slot ? slot.result as Promise<T> : null;
}

/** One-use: the prewarmed scan result when Rust confirms identical text and policy. */
export async function takePrewarmedScan<T>(finalText: string, finalPolicy: string): Promise<Promise<T> | null> {
  const slot = scanSlot;
  scanSlot = null;
  if (!slot) return null;
  const { sendPrepCall } = await import('./rustCore/send/sendPrepUnitClient');
  const answer = await sendPrepCall('privacyPrewarm', {
    op: 'scan', prewarmedText: slot.text, finalText, prewarmedPolicy: slot.policy, finalPolicy,
  });
  return answer.reuse === true ? slot.result as Promise<T> : null;
}
