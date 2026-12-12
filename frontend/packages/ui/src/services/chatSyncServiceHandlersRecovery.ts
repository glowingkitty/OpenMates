/**
 * chatSyncServiceHandlersRecovery.ts - Sealed completion recovery handlers.
 *
 * Claims server-sealed completion jobs, decrypts them with chat-derived recovery
 * keys, and commits only chat-key-encrypted assistant messages. Plaintext remains
 * transient in browser memory and never crosses the durable server boundary.
 */
import type { ChatSynchronizationService } from "./chatSyncService";
import type { Chat, Message, StoreEmbedPayload, StoreEmbedDiffPayload } from "../types/chat";
import type { EmbedType } from "../message_parsing/types";
import {
  deriveChatCompletionRecoveryKeypair,
  openChatCompletionRecoveryEnvelope,
  openRecoveryOutputEnvelope,
  openChatMetadataRecoveryEnvelope,
  type RecoveryOutputKind,
  type ChatCompletionRecoveryEnvelope,
} from "../utils/chatCompletionRecovery";
import { chatDB } from "./db";
import { persistGeneratedChatMetadata } from "./generatedChatMetadataPersistence";
import { getWorkspaceCacheIdentity } from "./workspaceQueryCache";
import { getWorkspaceCacheEpoch } from "./workspaceCacheLifecycle";
import { chatMetadataCache } from "./chatMetadataCache";
import { getApiEndpoint, storageArchiveFetch } from "../config/api";
import { userDB } from "./userDB";
import { chatKeyManager, computeKeyFingerprint } from "./encryption/ChatKeyManager";
import { ensureChatKeySafeForWrite } from "./chatKeyWriteGuard";
import { messagePreview, recoveredThinkingFields, RUST_UPDATES_POLICY, rustUpdatesPolicy } from "./chatSyncUpdatesPolicy";
import { webSocketService } from "./websocketService";
import { aiTypingStore } from "../stores/aiTypingStore";
import { notificationStore } from "../stores/notificationStore";
import { unreadMessagesStore } from "../stores/unreadMessagesStore";
import { isChatVisiblyActive } from "./chatNotificationVisibility";
import { announceChatMessageOnce, noteChatMessageCard } from "./chatMessageNotificationReceipt";
import {
  encryptChatKeyWithMasterKey, deriveEmbedKeyFromChatKey,
  encryptWithEmbedKey, decryptWithEmbedKey, wrapEmbedKeyWithMasterKey, wrapEmbedKeyWithChatKey,
  unwrapEmbedKeyWithMasterKey, unwrapEmbedKeyWithChatKey,
} from "./encryption/MetadataEncryptor";
import { encryptWithChatKey } from "./encryption/MessageEncryptor";
import { computeSHA256 } from "../message_parsing/utils";
import { reconstructEncryptedVersionRows, type EmbedVersionMeta } from "./embedDiffStore";
import { catalogContextFromSealedEmbed, historySourceFromSealedEmbed, isUnwrittenInitialDiffRead } from "./recoveryEmbedSource";
import { refreshRecoveryChatVersion } from "./chatRecoveryVersionRefresh";
import { recoveredChildRevisionReceipt } from "./rustCore/embeds/rustRecoveredChildRevision";
import { chatAfterRecoveredReply } from "./chatRecoveryVersionApply";
/** Opt-in shared Rust core build: the decision runs in the shared Worker `sync` unit. */
const RUST_SYNC_BUILD: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === "1";
function rustRecoveryPolicy() {
  return import("./rustCore/sync/rustRecoveryPolicy");
}
import { clearRecoveryFinalTimestamps, recoveryFinalTimestamp, waitForRecoveryFinalTimestamp } from "./recoveryAssistantTimestamp";
import { clearPersonalChatTurnBarriers, completePersonalChatTurn, failMatchingPersonalChatTurn } from "./personalChatTurnBarrier";
import {
  hasAcknowledgedRecoveredEmbed, markAcknowledgedRecoveredEmbed, withCanonicalEmbedWrite,
  type CanonicalEmbedWriteLease,
} from "./canonicalEmbedWriteCoordinator";

const CHAT_RECOVERY_PROTOCOL_VERSION = 1;
const CHAT_RECOVERY_EVENT_TIMEOUT_MS = 20_000;
const CHAT_RECOVERY_EVENT_MAX_RETRIES = 3;
const CHAT_RECOVERY_LEASE_EXPIRY_MS = 60_000;
const CHAT_RECOVERY_RETRY_DELAY_MS = CHAT_RECOVERY_LEASE_EXPIRY_MS + 1_000;
const INITIAL_SYNC_POLL_MS = 100;
const RECOVERY_PREREQUISITE_POLL_MS = 250;
const RECOVERY_PREREQUISITE_TIMEOUT_MS = 120_000;
const RECOVERY_RETRYABLE_ERROR_CODES = new Set(["lease_conflict"]);
// Another open client (tab or device) can claim and acknowledge the same job or
// output first; the late reader is told it no longer exists. Nothing was lost.
const RECOVERY_STALE_TERMINAL_ERROR_CODES = new Set(["recovery_job_not_found", "recovery_output_not_found"]);
const recoveryJobsInProgress = new Set<string>();
const recoveryJobSettlements = new Map<string, Promise<boolean>>();
const metadataJobsInProgress = new Set<string>();
const metadataChatQueues = new Map<string, Promise<void>>();
let metadataRecoveryObserved = false;
const recoveryOutputsInProgress = new Set<string>();
// Discovery pages can be queued before a durable ACK and consumed afterward.
// Keep recent, session-scoped identities so an older page cannot re-read an ACKed row.
const acknowledgedRecoveryOutputs = new Map<string, AvailableRecoveryOutput>();
const MAX_ACKNOWLEDGED_RECOVERY_OUTPUTS = 4096;
function rememberAcknowledgedRecoveryOutput(output: AvailableRecoveryOutput, generation: number): void {
  if (generation !== recoveryLifecycleGeneration) return;
  acknowledgedRecoveryOutputs.delete(output.record_id);
  acknowledgedRecoveryOutputs.set(output.record_id, output);
  if (acknowledgedRecoveryOutputs.size > MAX_ACKNOWLEDGED_RECOVERY_OUTPUTS) {
    acknowledgedRecoveryOutputs.delete(acknowledgedRecoveryOutputs.keys().next().value!);
  }
}

class RecoveryEventTimeoutError extends Error {}
// Only explicit gateway/service failures and canonical receipt timeouts qualify.
// Identity, authorization, cryptography and generic store rejections never do.
class RecoveryCanonicalTransientError extends Error { readonly code = "canonical_recovery_transient"; }
function canonicalReadError(operation: string, status: number): Error {
  const message = `${operation} (${status}).`;
  return [502, 503, 504].includes(status)
    ? new RecoveryCanonicalTransientError(message) : new Error(message);
}
class RecoveryParentVisibilityDeferredError extends Error {
  constructor(readonly parentEmbedId: string) { super("Canonical recovered child embed remained unavailable after valid store receipt."); }
}
type PendingCanonicalRetry = {
  output: AvailableRecoveryOutput; ownerId: string; keyFingerprint: string; generation: number; parentEmbedId?: string;
};
const pendingCanonicalRetries = new Map<string, PendingCanonicalRetry>();
const consumedCanonicalRetries = new Set<string>();
const activeCanonicalRetries = new Set<string>();
const hydratedRecoveryTurns = new Set<string>();
const acknowledgedCanonicalParents = new Set<string>();
const parentIdentity = (output: AvailableRecoveryOutput, parentId: string) =>
  `${output.root_chat_id}:${output.turn_id}:${output.target_chat_id}:${parentId}`;
const MAX_PENDING_CANONICAL_RETRIES = 128;
const MAX_RECENT_CANONICAL_IDENTITIES = 128;
function rememberRecentCanonicalIdentity(identities: Set<string>, identity: string, pinned: (value: string) => boolean): boolean {
  if (identities.has(identity)) identities.delete(identity);
  else if (identities.size >= MAX_RECENT_CANONICAL_IDENTITIES) {
    const oldest = [...identities].find((value) => !pinned(value));
    if (oldest === undefined) return false;
    identities.delete(oldest);
  }
  identities.add(identity);
  return true;
}
const recoveryTurnIdentity = (chatId: string, turnId: string) => `${chatId}:${turnId}`;

async function retryHydratedCanonicalOutputs(service: ChatSynchronizationService, chatId: string, turnId: string): Promise<void> {
  const turn = recoveryTurnIdentity(chatId, turnId);

  for (const [recordId, retry] of pendingCanonicalRetries) {
    if (recoveryTurnIdentity(retry.output.root_chat_id, retry.output.turn_id) !== turn) continue;
    if (retry.parentEmbedId
      ? !acknowledgedCanonicalParents.has(parentIdentity(retry.output, retry.parentEmbedId))
      : !hydratedRecoveryTurns.has(turn)) continue;
    // Keep queued/in-flight attempts pinned: capacity pressure must never
    // erase their consumed identity and turn a transient error into a loop.
    if (!rememberRecentCanonicalIdentity(consumedCanonicalRetries, recordId,
      (id) => activeCanonicalRetries.has(id) || pendingCanonicalRetries.has(id))) continue;
    pendingCanonicalRetries.delete(recordId);
    activeCanonicalRetries.add(recordId);
    try {
      if (retry.generation !== recoveryLifecycleGeneration) continue;
      const root = await chatDB.getChat(chatId);
      const key = await chatKeyManager.getKey(chatId);
      const ownerId = root?.user_id || (await userDB.getUserProfile())?.user_id;
      if (retry.generation !== recoveryLifecycleGeneration || !root || !key
        || ownerId !== retry.ownerId || computeKeyFingerprint(key) !== retry.keyFingerprint
        || (root.team_id ? await computeSHA256(root.team_id) : null) !== (retry.output.root_hashed_team_id ?? null)) continue;
      if (retry.generation !== recoveryLifecycleGeneration) continue;
      await handleRecoveryOutputsAvailableImpl(service, { outputs: [retry.output] });
    } finally {
      if (retry.generation === recoveryLifecycleGeneration) activeCanonicalRetries.delete(recordId);
    }
  }
}
function noteHydratedRecoveryTurn(service: ChatSynchronizationService, chatId: string, turnId: string): void {
  // Pending identities pin their readiness; otherwise retain only recent turns.
  if (!rememberRecentCanonicalIdentity(hydratedRecoveryTurns, recoveryTurnIdentity(chatId, turnId),
    (turn) => [...pendingCanonicalRetries.values()].some((retry) =>
      recoveryTurnIdentity(retry.output.root_chat_id, retry.output.turn_id) === turn))) return;
  void retryHydratedCanonicalOutputs(service, chatId, turnId).catch((error) => {
    console.error("[ChatSyncService:Recovery] Canonical retry scheduling failed:", error);
  });
}

class RecoveryStaleJobError extends Error {}
class RecoveryForegroundDeferredError extends Error {}
class RecoverySessionEndedError extends Error {}

let recoveryLifecycleGeneration = 0;
let recoveryAwaitingForegroundDiscovery = false;
let recoveryForegroundAcknowledged = false;
const deferredRecoveryJobs = new Map<string, AvailableRecoveryJob>();
const deferredRecoveryOutputs = new Map<string, AvailableRecoveryOutput>();
const foregroundDiscoveryJobs = new Map<string, AvailableRecoveryJob>();
const foregroundDiscoveryOutputs = new Map<string, AvailableRecoveryOutput>();
let recoveryLifecycleListenersInstalled = false;
let recoveryServiceInstance: ChatSynchronizationService | null = null;
let recoveryLifecycleTeardown: (() => void) | null = null;
const pendingForegroundWaiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();
const pendingRecoveryRequests = new Set<(error: unknown) => void>();
const pendingReplyDiscoveries = new Set<(error: unknown) => void>();

function waitForForegroundDiscovery(): Promise<void> {
  if (canRunRecovery()) return Promise.resolve();
  return new Promise((resolve, reject) => pendingForegroundWaiters.add({ resolve, reject }));
}

function assertRecoverySession(generation: number): void {
  if (generation !== recoveryLifecycleGeneration) throw new RecoverySessionEndedError("Recovery session ended.");
}

export function resetRecoveryLifecycleImpl(): void {
  pendingCanonicalRetries.clear();
  consumedCanonicalRetries.clear();
  activeCanonicalRetries.clear();
  hydratedRecoveryTurns.clear();
  acknowledgedCanonicalParents.clear();
  clearPersonalChatTurnBarriers();
  clearRecoveryFinalTimestamps();
  recoveryLifecycleGeneration += 1;
  recoveryLifecycleTeardown?.();
  recoveryLifecycleTeardown = null;
  recoveryLifecycleListenersInstalled = false;
  recoveryServiceInstance = null;
  recoveryAwaitingForegroundDiscovery = false;
  recoveryForegroundAcknowledged = false;
  deferredRecoveryJobs.clear();
  deferredRecoveryOutputs.clear();
  foregroundDiscoveryJobs.clear();
  foregroundDiscoveryOutputs.clear();
  const ended = new RecoverySessionEndedError("Recovery session ended.");
  for (const cancel of [...pendingRecoveryRequests]) cancel(ended);
  for (const cancel of [...pendingReplyDiscoveries]) cancel(ended);
  for (const waiter of pendingForegroundWaiters) waiter.reject(ended);
  pendingForegroundWaiters.clear();
  recoveryJobsInProgress.clear();
  recoveryJobSettlements.clear();
  metadataJobsInProgress.clear();
  metadataChatQueues.clear();
  metadataRecoveryObserved = false;
  recoveryOutputsInProgress.clear();
  acknowledgedRecoveryOutputs.clear();
  recoveryOutputPageQueue = Promise.resolve();
}

function recoveryPageIsVisible(): boolean {
  return typeof document === "undefined" || (
    document.visibilityState === "visible" &&
    (typeof document.hasFocus !== "function" || document.hasFocus())
  );
}

function sameRecoveryJob(a: AvailableRecoveryJob, b: AvailableRecoveryJob): boolean {
  return a.job_id === b.job_id && a.chat_id === b.chat_id && a.turn_id === b.turn_id
    && a.assistant_message_id === b.assistant_message_id && a.chat_key_version === b.chat_key_version;
}

function sameRecoveryOutput(a: AvailableRecoveryOutput, b: AvailableRecoveryOutput): boolean {
  return a.record_id === b.record_id && a.root_chat_id === b.root_chat_id
    && (a.root_hashed_team_id ?? null) === (b.root_hashed_team_id ?? null)
    && a.target_chat_id === b.target_chat_id && a.turn_id === b.turn_id
    && a.subject_id === b.subject_id && a.output_kind === b.output_kind
    && a.output_version === b.output_version && a.chat_key_version === b.chat_key_version
    && (a.message_role ?? null) === (b.message_role ?? null);
}

function canRunRecovery(): boolean {
  return recoveryPageIsVisible() && !recoveryAwaitingForegroundDiscovery;
}

export function prepareRecoveryLifecycleImpl(serviceInstance: ChatSynchronizationService): void {
  recoveryServiceInstance = serviceInstance;
  if (recoveryLifecycleListenersInstalled || typeof document === "undefined") return;
  recoveryLifecycleListenersInstalled = true;
  if (!recoveryPageIsVisible()) recoveryAwaitingForegroundDiscovery = true;
  const handleBackground = () => {
    if (!recoveryPageIsVisible()) {
      recoveryAwaitingForegroundDiscovery = true;
      recoveryForegroundAcknowledged = false;
      foregroundDiscoveryJobs.clear();
      foregroundDiscoveryOutputs.clear();
    }
  };
  document.addEventListener("visibilitychange", handleBackground);
  window.addEventListener("blur", handleBackground);
  const handleForegroundAck = (raw: unknown) => {
    const payload = raw as { is_foreground?: boolean };
    if (!recoveryAwaitingForegroundDiscovery || payload.is_foreground !== true || !recoveryPageIsVisible()) return;
    if (recoveryForegroundAcknowledged) return;
    recoveryForegroundAcknowledged = true;
    foregroundDiscoveryJobs.clear();
    foregroundDiscoveryOutputs.clear();
  };
  const handleDiscoveryComplete = (raw: unknown) => {
    const payload = raw as { status?: string };
    if (!recoveryAwaitingForegroundDiscovery || !recoveryForegroundAcknowledged
      || !recoveryPageIsVisible() || payload.status !== "completed") return;
    // The server's complete discovery is the authority for records that survived
    // a background transition. Keep the exact old identities only for matching.
    const jobs = [...foregroundDiscoveryJobs.values()].filter((job) =>
      !deferredRecoveryJobs.has(job.job_id) ||
      sameRecoveryJob(deferredRecoveryJobs.get(job.job_id)!, job));
    const outputs = [...foregroundDiscoveryOutputs.values()].filter((output) =>
      !deferredRecoveryOutputs.has(output.record_id) ||
      sameRecoveryOutput(deferredRecoveryOutputs.get(output.record_id)!, output));
    deferredRecoveryJobs.clear();
    deferredRecoveryOutputs.clear();
    foregroundDiscoveryJobs.clear();
    foregroundDiscoveryOutputs.clear();
    recoveryAwaitingForegroundDiscovery = false;
    recoveryForegroundAcknowledged = false;
    for (const cancel of pendingRecoveryRequests) cancel(
      new RecoveryForegroundDeferredError("Recovery request needs fresh authoritative discovery."),
    );
    for (const waiter of pendingForegroundWaiters) waiter.resolve();
    pendingForegroundWaiters.clear();
    // Let canceled in-flight requests release their in-progress identities first.
    const generation = recoveryLifecycleGeneration;
    const serviceInstance = recoveryServiceInstance;
    window.setTimeout(() => {
      if (generation !== recoveryLifecycleGeneration || !serviceInstance || !canRunRecovery()) return;
      void handleRecoveryJobsAvailableImpl(serviceInstance, { jobs });
      void handleRecoveryOutputsAvailableImpl(serviceInstance, { outputs });
      // Metadata jobs remain durable while backgrounded; rediscover their current state.
      if (metadataRecoveryObserved) void webSocketService.sendMessage("metadata_jobs_request", {}).catch(() => {});
    }, 0);
  };
  webSocketService.on("native_client_lifecycle_ack", handleForegroundAck);
  webSocketService.on("recovery_outputs_discovery_complete", handleDiscoveryComplete);
  recoveryLifecycleTeardown = () => {
    document.removeEventListener("visibilitychange", handleBackground);
    window.removeEventListener("blur", handleBackground);
    webSocketService.off("native_client_lifecycle_ack", handleForegroundAck);
    webSocketService.off("recovery_outputs_discovery_complete", handleDiscoveryComplete);
  };
}

class RecoveryProtocolError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface AvailableRecoveryJob {
  job_id: string;
  chat_id: string;
  turn_id: string;
  assistant_message_id: string;
  chat_key_version: number;
  created_at?: number;
}

type ReplyDiscovery = { jobs: AvailableRecoveryJob[]; pending: AvailableRecoveryJob[] };
let sendRecoveryDiscovery: { connection: object; promise: Promise<ReplyDiscovery> } | null = null;

/** The discovery fence follows every completion-job page on this socket. It
 * does not imply that the local encrypted persistence handlers have finished. */
function discoverRepliesForSend(): Promise<ReplyDiscovery> {
  const connection = webSocketService.getConnectionForSend();
  if (!connection || !recoveryPageIsVisible()) return Promise.reject(new Error('Reply recovery requires a connected foreground chat.'));
  if (sendRecoveryDiscovery?.connection === connection) return sendRecoveryDiscovery.promise;
  const requestId = crypto.randomUUID();
  const promise = new Promise<ReplyDiscovery>((resolve, reject) => {
    const jobs = new Map<string, AvailableRecoveryJob>(), pending = new Map<string, AvailableRecoveryJob>();
    let acknowledged = false;
    const cleanup = () => {
      clearTimeout(timeout);
      webSocketService.removeEventListener('message', received);
      webSocketService.removeEventListener('close', closed);
      pendingReplyDiscoveries.delete(cancel);
    };
    const cancel = (error: unknown) => { cleanup(); reject(error); };
    const closed = () => cancel(new RecoverySessionEndedError('Reply recovery connection ended.'));
    const ack = (raw: unknown) => {
      if ((raw as { is_foreground?: boolean })?.is_foreground === true) acknowledged = true;
    };
    const page = (raw: unknown) => {
      const value = raw as { request_id?: string; jobs?: AvailableRecoveryJob[]; pending_jobs?: AvailableRecoveryJob[] };
      if (value.request_id !== requestId) return;
      for (const job of value.jobs ?? []) { jobs.set(job.job_id, job); pending.set(job.job_id, job); }
      for (const job of value.pending_jobs ?? []) pending.set(job.job_id, job);
    };
    const complete = (raw: unknown) => {
      if ((raw as { request_id?: string })?.request_id !== requestId) return;
      if (!acknowledged) return;
      const status = (raw as { status?: string })?.status;
      if (webSocketService.getConnectionForSend() !== connection || (status !== 'completed' && status !== 'disabled')) {
        cancel(new Error('Completed reply discovery did not finish.'));
        return;
      }
      // Before the recovery protocol epoch is activated the server reports
      // 'disabled': completions persist through the legacy path, so no recovery
      // job can exist and the follow-up send must proceed with nothing to restore.
      cleanup();
      resolve(status === 'disabled' ? { jobs: [], pending: [] } : { jobs: [...jobs.values()], pending: [...pending.values()] });
    };
    const received = (event: Event) => {
      const frame = (event as CustomEvent<{ type?: string; payload?: unknown }>).detail;
      if (frame?.type === 'native_client_lifecycle_ack') ack(frame.payload);
      else if (frame?.type === 'recovery_jobs_available') page(frame.payload);
      else if (frame?.type === 'recovery_outputs_discovery_complete') complete(frame.payload);
    };
    const timeout = setTimeout(() => cancel(new Error('Completed reply discovery timed out.')), CHAT_RECOVERY_EVENT_TIMEOUT_MS);
    pendingReplyDiscoveries.add(cancel);
    // Raw frame events are synchronous and precede typed async handlers. A job
    // handler waiting for initial sync must not let its completion fence pass it.
    webSocketService.addEventListener('message', received);
    webSocketService.addEventListener('close', closed);
    try { webSocketService.requestForegroundRecoveryDiscovery(requestId); } catch (error) { cancel(error); }
  });
  const request = { connection, promise };
  sendRecoveryDiscovery = request;
  const release = () => { if (sendRecoveryDiscovery === request) sendRecoveryDiscovery = null; };
  void promise.then(release, release);
  return promise;
}

/** Reload discards in-memory predecessor turns. Restore already completed
 * replies before taking a new history snapshot; active inference has no job. */
export async function recoverCompletedRepliesBeforeSend(
  service: ChatSynchronizationService, chatId: string,
): Promise<number | null> {
  prepareRecoveryLifecycleImpl(service);
  const generation = recoveryLifecycleGeneration, connection = webSocketService.getConnectionForSend();
  const deadline = Date.now() + RECOVERY_PREREQUISITE_TIMEOUT_MS;
  const observed = new Map<string, AvailableRecoveryJob>();
  do {
    assertRecoverySession(generation);
    if (connection !== webSocketService.getConnectionForSend()) throw new RecoverySessionEndedError('Reply recovery connection changed.');
    const discovery = await discoverRepliesForSend();
    const pending = discovery.pending.filter(job => job.chat_id === chatId);
    for (const job of pending) observed.set(job.job_id, job);
    const available = discovery.jobs.filter(job => job.chat_id === chatId);
    await handleRecoveryJobsAvailableImpl(service, { jobs: available });
    assertRecoverySession(generation);
    for (const job of available) {
      let recovered = await recoveryJobSettlements.get(job.job_id);
      if (!recovered && deferredRecoveryJobs.has(job.job_id) && canRunRecovery()) {
        // The fresh discovery fence canceled an older background claim. Its
        // settled failure is not the outcome of this newly authorized attempt.
        deferredRecoveryJobs.delete(job.job_id);
        await handleRecoveryJobsAvailableImpl(service, { jobs: [job] });
        recovered = await recoveryJobSettlements.get(job.job_id);
      }
      if (recovered !== true) throw new Error('The previous encrypted reply could not be recovered.');
    }
    // A live lease on another connection must settle or expire before this send.
    if (pending.some(job => !available.some(value => value.job_id === job.job_id))) {
      await new Promise(resolve => setTimeout(resolve, 1_000));
      continue;
    }
    if (observed.size === 0) return null;
    await service.requestChatContentBatch_FOR_HANDLERS_ONLY([chatId]);
    for (const job of observed.values()) {
      let row = await chatDB.getMessage(job.assistant_message_id);
      const hydrationDeadline = Math.min(deadline, Date.now() + 5_000);
      while ((!row || row.chat_id !== chatId || row.role !== 'assistant') && Date.now() < hydrationDeadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
        assertRecoverySession(generation);
        if (connection !== webSocketService.getConnectionForSend()) throw new RecoverySessionEndedError('Reply recovery connection changed.');
        row = await chatDB.getMessage(job.assistant_message_id);
      }
      if (!row || row.chat_id !== chatId || row.role !== 'assistant') throw new Error('The previous encrypted reply has not hydrated.');
    }
    const chat = await chatDB.getChat(chatId);
    const canonical = chat ? await refreshRecoveryChatVersion(chat) : null;
    assertRecoverySession(generation);
    if (!canonical) throw new Error('The recovered reply has no canonical chat version.');
    return canonical.messages_v;
  } while (Date.now() < deadline);
  throw new Error('The previous encrypted reply is still being recovered.');
}

interface AvailableRecoveryOutput {
  record_id: string;
  root_chat_id: string;
  root_hashed_team_id?: string | null;
  target_chat_id: string;
  turn_id: string;
  subject_id: string;
  output_kind: RecoveryOutputKind;
  output_version: number;
  chat_key_version: number;
  message_role?: "user" | "assistant" | null;
}

interface RecoveryPrerequisites {
  chat: Chat;
  chatKey: Uint8Array;
}

interface RecoveredEmbedReceipt {
  digest: string;
  source: "head" | "version_row";
  embed?: Record<string, unknown>;
}

export async function sendEmbedStoreWithReceipt(
  eventType: "store_embed" | "store_embed_diff",
  confirmedType: "store_embed_confirmed" | "store_embed_diff_confirmed",
  payload: Record<string, unknown>, embedId: string, version: number | undefined,
  recoveryRecordId: string,
): Promise<RecoveredEmbedReceipt> {
  const requestId = crypto.randomUUID();
  let stop = () => {};
  let releaseErrorOwnership = () => {};
  const confirmation = new Promise<RecoveredEmbedReceipt>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      stop();
      reject(new RecoveryCanonicalTransientError(`Canonical ${eventType} confirmation timed out.`));
    }, CHAT_RECOVERY_EVENT_TIMEOUT_MS);
    const onConfirmed = (raw: unknown) => {
      const event = raw as Record<string, unknown>;
      if (event.request_id !== requestId || event.embed_id !== embedId
        || (version !== undefined && event.version_number !== version)) return;
      stop();
      const source = event.canonical_source;
      const digest = event.canonical_digest;
      const expectedSource = eventType === "store_embed" ? "head" : "version_row";
      if (source !== expectedSource || typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
        reject(new Error("Canonical embed write receipt was incomplete."));
      } else resolve({ digest, source: source as "head" | "version_row" });
    };
    const onError = (raw: unknown) => {
      const event = raw as Record<string, unknown>;
      if (event.request_id !== requestId || typeof event.code !== "string") return;
      stop();
      reject(new RecoveryProtocolError(event.code, `Canonical ${eventType} storage was rejected.`));
    };
    stop = () => {
      window.clearTimeout(timer);
      webSocketService.off(confirmedType, onConfirmed);
      releaseErrorOwnership();
    };
    webSocketService.on(confirmedType, onConfirmed);
    // This request owns its rejection: recovery handles it, so the default
    // handler must not also show it as a "Server error" notification.
    releaseErrorOwnership = webSocketService.ownEmbedProtocolRequest(requestId, onError);
  });
  try {
    await webSocketService.sendMessage(eventType, {
      ...payload, request_id: requestId, recovery_record_id: recoveryRecordId,
    });
    return await confirmation;
  } catch (error) {
    stop();
    throw error;
  }
}

async function verifyExactCanonicalEmbedWrappers(
  output: Pick<AvailableRecoveryOutput, "target_chat_id">, keySubject: string,
  embedKey: Uint8Array, chatKey: Uint8Array,
): Promise<Array<Record<string, unknown>>> {
  const chat = await chatDB.getChat(output.target_chat_id);
  const query = chat?.team_id ? `?team_id=${encodeURIComponent(chat.team_id)}` : "";
  const response = await storageArchiveFetch(getApiEndpoint(
    `/v1/embeds/chats/${encodeURIComponent(output.target_chat_id)}/embeds/${encodeURIComponent(keySubject)}${query}`,
  ), { credentials: "include" });
  if (!response.ok) throw canonicalReadError("Canonical embed wrapper read failed", response.status);
  const page = await response.json() as {
    embed?: Record<string, unknown>; embed_keys?: Array<Record<string, unknown>>;
    embed_keys_has_more_after?: boolean; embed_keys_end_cursor?: string;
    oversized_embed_key_id?: string | null;
  };
  const hashedSubject = await computeSHA256(keySubject);
  const hashedChat = await computeSHA256(output.target_chat_id);
  const ownerHash = page.embed?.hashed_user_id;
  if (page.embed?.embed_id !== keySubject || typeof ownerHash !== "string"
    || !Array.isArray(page.embed_keys) || page.oversized_embed_key_id) {
    throw new Error("Canonical recovery embed wrapper proof was incomplete.");
  }
  const wrappers = [...page.embed_keys];
  let more = page.embed_keys_has_more_after === true;
  let cursor = page.embed_keys_end_cursor;
  const cursors = new Set<string>();
  let pages = 1;
  // Historical duplicates remain durable. Exhaust the scoped key window before
  // proving equivalence; never silently validate only its first page.
  while (more) {
    if (!cursor || cursors.has(cursor) || ++pages > 8 || wrappers.length >= 128) {
      throw new Error("Canonical recovery embed wrapper proof was incomplete.");
    }
    cursors.add(cursor);
    const params = new URLSearchParams({ embed_ids: keySubject, after_key_id: cursor });
    if (chat?.team_id) params.set("team_id", chat.team_id);
    const continuation = await storageArchiveFetch(getApiEndpoint(
      `/v1/embeds/chats/${encodeURIComponent(output.target_chat_id)}/keys/window?${params}`,
    ), { credentials: "include" });
    if (!continuation.ok) throw canonicalReadError("Canonical embed wrapper read failed", continuation.status);
    const next = await continuation.json() as {
      embed_keys?: Array<Record<string, unknown>>; has_more_after?: boolean;
      end_cursor?: string; oversized_key_id?: string | null;
    };
    if (!Array.isArray(next.embed_keys) || !next.embed_keys.length || next.oversized_key_id) {
      throw new Error("Canonical recovery embed wrapper proof was incomplete.");
    }
    wrappers.push(...next.embed_keys);
    more = next.has_more_after === true;
    cursor = next.end_cursor;
  }
  if (wrappers.length > 128
    || !wrappers.some((row) => row.key_type === "chat" && row.hashed_chat_id === hashedChat)
    || (!chat?.team_id && !wrappers.some((row) => row.key_type === "master" && row.hashed_chat_id == null))) {
    throw new Error("Canonical recovery embed wrappers were not exact.");
  }
  for (const wrapper of wrappers) {
    if (wrapper.hashed_embed_id !== hashedSubject || wrapper.hashed_user_id !== ownerHash
      || !["master", "chat"].includes(String(wrapper.key_type))
      || (wrapper.key_type === "master" ? chat?.team_id || wrapper.hashed_chat_id != null
        : wrapper.hashed_chat_id !== hashedChat)
      || ["hashed_project_id", "hashed_plan_id", "hashed_team_id", "team_key_epoch"]
        .some((field) => wrapper[field] != null)
      || typeof wrapper.encrypted_embed_key !== "string" || !wrapper.encrypted_embed_key) {
      throw new Error("Canonical recovery embed wrapper scope was invalid.");
    }
    const unwrapped = wrapper.key_type === "master"
      ? await unwrapEmbedKeyWithMasterKey(wrapper.encrypted_embed_key, keySubject)
      : await unwrapEmbedKeyWithChatKey(wrapper.encrypted_embed_key, chatKey, {
        embedId: keySubject, chatId: output.target_chat_id,
      });
    if (!unwrapped || unwrapped.length !== embedKey.length
      || unwrapped.some((value, index) => value !== embedKey[index])) {
      throw new Error("Canonical recovery embed wrapper did not open to the expected key.");
    }
  }
  return wrappers;
}

async function readRecoveredCanonicalEmbed(
  output: Pick<AvailableRecoveryOutput, "target_chat_id" | "subject_id" | "output_version">,
  expectedContent: string, expectedType: string,
  expectedMessageId: string, embedKey: Uint8Array,
  onPriorHead?: (encryptedType: string) => void,
): Promise<RecoveredEmbedReceipt | null> {
  const chat = await chatDB.getChat(output.target_chat_id);
  const query = chat?.team_id ? `?team_id=${encodeURIComponent(chat.team_id)}` : "";
  const response = await storageArchiveFetch(getApiEndpoint(
    `/v1/embeds/chats/${encodeURIComponent(output.target_chat_id)}/embeds/${encodeURIComponent(output.subject_id)}${query}`,
  ), { credentials: "include" });
  if (response.status === 404) return null;
  if (!response.ok) throw canonicalReadError("Canonical embed read failed", response.status);
  const page = await response.json() as { embed?: Record<string, unknown> };
  const embed = page.embed;
  if (!embed || embed.embed_id !== output.subject_id) throw new Error("Canonical embed identity mismatch.");
  if (embed.hashed_chat_id !== await computeSHA256(output.target_chat_id)) {
    throw new Error("Canonical embed chat identity mismatch.");
  }
  if (embed.hashed_message_id !== await computeSHA256(expectedMessageId)) {
    throw new Error("Canonical embed message identity mismatch.");
  }
  if (typeof embed.encrypted_type !== "string"
    || await decryptWithEmbedKey(embed.encrypted_type, embedKey) !== expectedType) {
    throw new Error("Canonical embed type identity mismatch.");
  }
  const version = Number(embed.version_number || 1);
  if (version > output.output_version) {
    const versionQuery = new URLSearchParams({ capability: "bounded-v1", chat_id: output.target_chat_id });
    if (chat?.team_id) versionQuery.set("team_id", chat.team_id);
    const versionResponse = await storageArchiveFetch(getApiEndpoint(
      `/v1/embeds/${encodeURIComponent(output.subject_id)}/versions/${output.output_version}?${versionQuery}`,
    ), { credentials: "include" });
    if (!versionResponse.ok) throw canonicalReadError("Canonical historical embed read failed", versionResponse.status);
    const history = await versionResponse.json() as {
      embed_id?: string; version_number?: number; rows?: EmbedVersionMeta[];
    };
    if (history.embed_id !== output.subject_id || history.version_number !== output.output_version
      || !Array.isArray(history.rows)) throw new Error("Canonical historical embed identity mismatch.");
    const last = history.rows[history.rows.length - 1];
    if (!last || last.version_number !== output.output_version
      || (!last.encrypted_snapshot && !last.encrypted_patch)) {
      throw new Error("Canonical historical embed row is missing.");
    }
    const plaintext = await reconstructEncryptedVersionRows(history.rows, embedKey);
    if (plaintext !== await historySourceFromSealedEmbed(expectedContent, expectedType)) {
      throw new Error("Canonical historical embed content differs from sealed output.");
    }
    return {
      digest: await computeSHA256(JSON.stringify([
        last.encrypted_snapshot ?? null, last.encrypted_patch ?? null,
      ])), source: "version_row", embed,
    };
  }
  if (version < output.output_version) {
    // The authenticated old head has the same decrypted type and embed key.
    // Reuse its ciphertext so an advancing revision does not recipher type
    // metadata or invalidate the old version's key lineage.
    onPriorHead?.(embed.encrypted_type);
    return null;
  }
  if (typeof embed.encrypted_content !== "string") return null;
  const plaintext = await decryptWithEmbedKey(embed.encrypted_content, embedKey);
  if (plaintext !== expectedContent) throw new Error("Canonical embed content differs from sealed recovery output.");
  return { digest: await computeSHA256(embed.encrypted_content), source: "head", embed };
}

/** Reuse an ACKed recovery head; a late normal event must not replace it or regress its version. */
export async function reuseAcknowledgedRecoveredEmbed(
  lease: CanonicalEmbedWriteLease,
  data: {
    embed_id: string; chat_id: string; message_id: string; content: string;
    type: string; version_number?: number; parent_embed_id?: string | null;
    app_id?: string; skill_id?: string;
  },
  embedKey: Uint8Array, chatKey: Uint8Array,
): Promise<boolean> {
  const version = data.version_number ?? 1;
  if (!hasAcknowledgedRecoveredEmbed(lease, data.chat_id, version)) return false;
  const identity = {
    subject_id: data.embed_id, target_chat_id: data.chat_id, output_version: version,
  };
  const canonical = await readRecoveredCanonicalEmbed(
    identity, data.content, data.type, data.message_id, embedKey,
  );
  if (!canonical?.embed || typeof canonical.embed.encrypted_content !== "string"
    || typeof canonical.embed.encrypted_type !== "string") {
    throw new Error("Acknowledged recovery head was unavailable for ordinary reuse.");
  }
  const wrappers = await verifyExactCanonicalEmbedWrappers(
    identity, data.parent_embed_id || data.embed_id, embedKey, chatKey,
  );
  const { embedStore } = await import("./embedStore");
  await embedStore.storeEmbedKeys(wrappers.map((row) => ({
    hashed_embed_id: row.hashed_embed_id as string,
    key_type: row.key_type as "master" | "chat",
    hashed_chat_id: (row.hashed_chat_id as string) || null,
    encrypted_embed_key: row.encrypted_embed_key as string,
    hashed_user_id: row.hashed_user_id as string,
    created_at: row.created_at as number,
  })));
  const embed = canonical.embed;
  await embedStore.putEncrypted(`embed:${data.embed_id}`, {
    embed_id: data.embed_id, encrypted_content: embed.encrypted_content,
    encrypted_type: embed.encrypted_type, encrypted_text_preview: embed.encrypted_text_preview,
    status: embed.status, hashed_chat_id: embed.hashed_chat_id,
    hashed_message_id: embed.hashed_message_id, hashed_user_id: embed.hashed_user_id,
    embed_ids: embed.embed_ids, parent_embed_id: embed.parent_embed_id,
    version_number: embed.version_number, is_private: embed.is_private,
    is_shared: embed.is_shared, createdAt: embed.created_at, updatedAt: embed.updated_at,
  }, data.type as EmbedType, undefined,
  await catalogContextFromSealedEmbed(data.content, data.app_id, data.skill_id) ?? undefined);
  return true;
}

async function readRecoveredCanonicalDiff(
  output: AvailableRecoveryOutput, expectedSnapshot: string | null,
  expectedPatch: string | null, embedKey: Uint8Array,
): Promise<string | null> {
  const chat = await chatDB.getChat(output.target_chat_id);
  const query = new URLSearchParams({ capability: "bounded-v1", chat_id: output.target_chat_id });
  if (chat?.team_id) query.set("team_id", chat.team_id);
  const response = await storageArchiveFetch(getApiEndpoint(
    `/v1/embeds/${encodeURIComponent(output.subject_id)}/versions/${output.output_version}?${query}`,
  ), { credentials: "include" });
  if (response.status === 404) return null;
  if (!response.ok) {
    if ([502, 503, 504].includes(response.status)) throw canonicalReadError("Canonical diff read failed", response.status);
    const error = await response.json().catch(() => null) as { detail?: unknown } | null;
    if (RUST_SYNC_BUILD
      ? await (await rustRecoveryPolicy()).isUnwrittenInitialDiffRead(response.status, error?.detail, output.output_version)
      : isUnwrittenInitialDiffRead(response.status, error?.detail, output.output_version)) return null;
    const detail = typeof error?.detail === "string" ? error.detail.slice(0, 80) : "unknown";
    throw new Error(`Canonical diff read failed (${response.status}: ${detail}).`);
  }
  const page = await response.json() as { rows?: Array<Record<string, unknown>> };
  const row = page.rows?.find((candidate) => candidate.version_number === output.output_version);
  if (!row) return null;
  const snapshot = typeof row.encrypted_snapshot === "string" ? row.encrypted_snapshot : null;
  const patch = typeof row.encrypted_patch === "string" ? row.encrypted_patch : null;
  if ((snapshot ? await decryptWithEmbedKey(snapshot, embedKey) : null) !== expectedSnapshot
    || (patch ? await decryptWithEmbedKey(patch, embedKey) : null) !== expectedPatch) {
    throw new Error("Canonical diff content differs from sealed recovery output.");
  }
  return computeSHA256(JSON.stringify([snapshot, patch]));
}

async function persistRecoveredEmbed(
  output: AvailableRecoveryOutput, content: Record<string, unknown>,
  chatKey: Uint8Array, ownerId: string,
): Promise<RecoveredEmbedReceipt> {
  if (content.embed_id !== output.subject_id) throw new Error("Recovered embed identity mismatch.");
  const embedId = output.subject_id;
  const parentEmbedId = typeof content.parent_embed_id === "string" ? content.parent_embed_id : null;
  const embedKey = await deriveEmbedKeyFromChatKey(chatKey, parentEmbedId || embedId);
  const ownerHash = await computeSHA256(ownerId);
  if (output.output_kind === "diff") {
    if (content.version_number !== output.output_version) throw new Error("Recovered diff version mismatch.");
    const expectedSnapshot = typeof content.snapshot === "string" ? content.snapshot : null;
    const expectedPatch = typeof content.patch === "string" ? content.patch : null;
    const { getEmbedDiffs } = await import("./embedDiffStore");
    const local = (await getEmbedDiffs(embedId))
      .find((row) => row.version_number === output.output_version);
    if (local && ((local.encrypted_snapshot
      ? await decryptWithEmbedKey(local.encrypted_snapshot, embedKey) : null) !== expectedSnapshot
      || (local.encrypted_patch
        ? await decryptWithEmbedKey(local.encrypted_patch, embedKey) : null) !== expectedPatch)) {
      throw new Error("Local streamed history differs from sealed recovery output.");
    }
    const existingDigest = await readRecoveredCanonicalDiff(output, expectedSnapshot, expectedPatch, embedKey);
    if (existingDigest) return { digest: existingDigest, source: "version_row" };
    const snapshot = expectedSnapshot ? await encryptWithEmbedKey(expectedSnapshot, embedKey) : null;
    const patch = expectedPatch ? await encryptWithEmbedKey(expectedPatch, embedKey) : null;
    if ((output.output_version === 1 && (!snapshot || patch))
      || (output.output_version > 1 && !patch)) throw new Error("Recovered diff has no required snapshot or patch.");
    const diff: StoreEmbedDiffPayload = {
      embed_id: embedId, version_number: output.output_version,
      encrypted_snapshot: snapshot, encrypted_patch: patch,
      hashed_user_id: ownerHash,
      created_at: typeof content.created_at === "number" ? content.created_at : Math.floor(Date.now() / 1000),
    };
    const writeReceipt = await sendEmbedStoreWithReceipt("store_embed_diff", "store_embed_diff_confirmed",
      diff as unknown as Record<string, unknown>, embedId, output.output_version, output.record_id);
    const savedDigest = await readRecoveredCanonicalDiff(output, expectedSnapshot, expectedPatch, embedKey);
    if (!savedDigest) throw new Error("Canonical recovered diff remained unavailable after store receipt.");
    if (writeReceipt.source !== "version_row" || writeReceipt.digest !== savedDigest) {
      throw new Error("Canonical recovered diff receipt did not match its reread.");
    }
    return { digest: savedDigest, source: "version_row" };
  }
  if (content.version_number !== undefined && content.version_number !== output.output_version) {
    throw new Error("Recovered embed version mismatch.");
  }
  if (typeof content.content !== "string" || typeof content.type !== "string"
    || typeof content.message_id !== "string") throw new Error("Recovered embed payload was invalid.");
  if (content.chat_id !== output.target_chat_id) throw new Error("Recovered embed chat identity mismatch.");
  const targetChat = await chatDB.getChat(output.target_chat_id);
  if (!targetChat) throw new Error("Recovered embed target chat was unavailable.");
  const catalog = await catalogContextFromSealedEmbed(content.content, content.app_id, content.skill_id);
  let priorEncryptedType: string | null = null;
  const existingDigest = await readRecoveredCanonicalEmbed(
    output, content.content, content.type, content.message_id, embedKey,
    (ciphertext) => { priorEncryptedType = ciphertext; },
  );
  if (existingDigest) {
    // A readable canonical head is already durable. Prove every wrapper opens
    // to its expected key, including historical duplicates, without reciphering
    // or rewriting any existing encrypted record.
    await verifyExactCanonicalEmbedWrappers(output, parentEmbedId || embedId, embedKey, chatKey);
    return existingDigest;
  }
  const encryptedContent = existingDigest ? null : await encryptWithEmbedKey(content.content, embedKey);
  const encryptedType = priorEncryptedType ?? await encryptWithEmbedKey(content.type, embedKey);
  if ((!encryptedContent && !existingDigest) || !encryptedType) throw new Error("Recovered embed encryption failed.");
  if (priorEncryptedType) {
    await verifyExactCanonicalEmbedWrappers(output, parentEmbedId || embedId, embedKey, chatKey);
  }
  const encryptedPreview = typeof content.text_preview === "string"
    ? await encryptWithEmbedKey(content.text_preview, embedKey) : undefined;
  const storePayload: StoreEmbedPayload & {
    chat_id: string; team_id: string | null; app_id?: string; skill_id?: string;
  } = {
    embed_id: embedId, encrypted_content: encryptedContent as string, encrypted_type: encryptedType,
    chat_id: output.target_chat_id, team_id: targetChat.team_id ?? null,
    ...(catalog ?? {}),
    encrypted_text_preview: encryptedPreview || undefined,
    status: "finished", hashed_chat_id: await computeSHA256(output.target_chat_id),
    hashed_message_id: await computeSHA256(content.message_id), hashed_user_id: ownerHash,
    ...(typeof content.task_id === "string" && content.task_id
      ? { hashed_task_id: await computeSHA256(content.task_id) } : {}),
    version_number: output.output_version,
    parent_embed_id: parentEmbedId || undefined,
    embed_ids: Array.isArray(content.embed_ids) ? content.embed_ids as string[] : undefined,
    is_private: content.is_private === true, is_shared: content.is_shared === true,
    created_at: typeof content.createdAt === "number" ? content.createdAt : Math.floor(Date.now() / 1000),
    updated_at: typeof content.updatedAt === "number" ? content.updatedAt : Math.floor(Date.now() / 1000),
  };
  const atomicPayload = storePayload as unknown as Record<string, unknown>;
  if (!parentEmbedId && !priorEncryptedType) {
    if (output.output_version !== 1) throw new Error("Initial recovery embed version was invalid.");
    const wrappedMaster = await wrapEmbedKeyWithMasterKey(embedKey);
    const wrappedChat = await wrapEmbedKeyWithChatKey(embedKey, chatKey);
    if (!wrappedMaster || !wrappedChat) throw new Error("Recovered embed key wrapping failed.");
    const hashedEmbedId = await computeSHA256(embedId);
    atomicPayload.recovery_key_wrappers = [
      { hashed_embed_id: hashedEmbedId, key_type: "master", hashed_chat_id: null,
        encrypted_embed_key: wrappedMaster, hashed_user_id: ownerHash, created_at: Math.floor(Date.now() / 1000) },
      { hashed_embed_id: hashedEmbedId, key_type: "chat", hashed_chat_id: await computeSHA256(output.target_chat_id),
        encrypted_embed_key: wrappedChat, hashed_user_id: ownerHash, created_at: Math.floor(Date.now() / 1000) },
    ];
    atomicPayload.recovery_message_id = content.message_id;
  }
  const writeReceipt = await sendEmbedStoreWithReceipt("store_embed", "store_embed_confirmed",
    atomicPayload, embedId, undefined, output.record_id);
  const savedDigest = await readRecoveredCanonicalEmbed(
    output, content.content, content.type, content.message_id, embedKey,
  );
  if (!savedDigest) {
    // A child GET requires its finished parent and wrappers. A valid durable
    // child receipt alone cannot make that dependency visible.
    if (writeReceipt && parentEmbedId) throw new RecoveryParentVisibilityDeferredError(parentEmbedId);
    throw new Error("Canonical recovered embed remained unavailable after store receipt.");
  }
  if (writeReceipt && (writeReceipt.source !== savedDigest.source || writeReceipt.digest !== savedDigest.digest)) {
    throw new Error("Canonical recovered embed receipt did not match its reread.");
  }
  await verifyExactCanonicalEmbedWrappers(output, parentEmbedId || embedId, embedKey, chatKey);
  return savedDigest;
}

function encodeRecoveryChatKey(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function waitForInitialSync(serviceInstance: ChatSynchronizationService): Promise<void> {
  const deadline = Date.now() + RECOVERY_PREREQUISITE_TIMEOUT_MS;
  while (!serviceInstance.hasCompletedInitialSync_FOR_HANDLERS_ONLY) {
    if (Date.now() >= deadline) {
      throw new Error("Recovery job processing timed out waiting for initial chat sync.");
    }
    await new Promise((resolve) => window.setTimeout(resolve, INITIAL_SYNC_POLL_MS));
  }
}

async function waitForRecoveryPrerequisites(job: Pick<AvailableRecoveryJob, "chat_id">): Promise<RecoveryPrerequisites | null> {
  const deadline = Date.now() + RECOVERY_PREREQUISITE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const chat = await chatDB.getChat(job.chat_id);
    if (!chat) {
      await new Promise((resolve) => window.setTimeout(resolve, RECOVERY_PREREQUISITE_POLL_MS));
      continue;
    }

    const chatKey = await chatKeyManager.getKey(job.chat_id);
    if (!chatKey) {
      await new Promise((resolve) => window.setTimeout(resolve, RECOVERY_PREREQUISITE_POLL_MS));
      continue;
    }

    if (chat.user_id) return { chat, chatKey };

    const userProfile = await userDB.getUserProfile();
    if (userProfile?.user_id) {
      const hydratedChat = { ...chat, user_id: userProfile.user_id };
      await chatDB.updateChat(hydratedChat);
      return { chat: hydratedChat, chatKey };
    }

    await new Promise((resolve) => window.setTimeout(resolve, RECOVERY_PREREQUISITE_POLL_MS));
  }
  return null;
}

function waitForRecoveryEvent(
  type: string,
  jobId: string,
  requestId: string,
  timeoutMs: number,
): {
  promise: Promise<Record<string, unknown>>;
  cancel: (error: unknown) => void;
} {
  let cancel = (_error: unknown): void => {};
  const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new RecoveryEventTimeoutError(`${type} timed out for recovery job ${jobId}`));
    }, timeoutMs);
    const handleEvent = (payload: unknown) => {
      const event = payload as Record<string, unknown>;
      if (
        (event.job_id !== jobId && event.record_id !== jobId) ||
        event.request_id !== requestId
      ) return;
      cleanup();
      resolve(event);
    };
    const handleError = (payload: unknown) => {
      const event = payload as Record<string, unknown>;
      if (
        event.job_id !== jobId ||
        event.request_id !== requestId ||
        typeof event.code !== "string"
      ) return;
      if (RECOVERY_STALE_TERMINAL_ERROR_CODES.has(event.code)) {
        cleanup();
        reject(new RecoveryStaleJobError(
          typeof event.message === "string" ? event.message : `${type} referenced a stale recovery job.`,
        ));
        return;
      }
      if (event.code === "recovery_requires_foreground") {
        cleanup();
        recoveryAwaitingForegroundDiscovery = true;
        recoveryForegroundAcknowledged = false;
        if (recoveryPageIsVisible()) webSocketService.requestForegroundRecoveryDiscovery();
        reject(new RecoveryForegroundDeferredError("Recovery paused until foreground discovery."));
        return;
      }
      if (RECOVERY_RETRYABLE_ERROR_CODES.has(event.code)) return;
      cleanup();
      reject(new RecoveryProtocolError(
        event.code,
        typeof event.message === "string" ? event.message : `${type} was rejected.`,
      ));
    };
    const handleVisibility = () => {
      if (!recoveryPageIsVisible()) window.clearTimeout(timeout);
    };
    const cleanup = () => {
      window.clearTimeout(timeout);
      webSocketService.off(type, handleEvent);
      webSocketService.off("error", handleError);
      pendingRecoveryRequests.delete(cancel);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", handleVisibility);
      if (typeof window !== "undefined") window.removeEventListener("blur", handleVisibility);
    };
    cancel = (error: unknown) => {
      cleanup();
      reject(error);
    };
    pendingRecoveryRequests.add(cancel);
    webSocketService.on(type, handleEvent);
    webSocketService.on("error", handleError);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", handleVisibility);
    if (typeof window !== "undefined") window.addEventListener("blur", handleVisibility);
  });
  return { promise, cancel };
}

async function storeRecoveredCheckpoint(
  output: AvailableRecoveryOutput,
  content: Record<string, unknown>,
  encryptedSummary: string,
): Promise<void> {
  if (content.summary_message_id !== output.subject_id
    || typeof content.compressed_up_to_timestamp !== "number"
    || typeof content.compressed_up_to_message_id !== "string"
    || !content.compressed_up_to_message_id
    || typeof content.compressed_message_count !== "number"
    || typeof content.summary_token_estimate !== "number") {
    throw new Error("Recovery checkpoint identity or boundary was invalid.");
  }
  const confirmation = new Promise<Record<string, unknown>>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      webSocketService.off("chat_compression_checkpoint_stored", onStored);
      reject(new RecoveryEventTimeoutError("Checkpoint canonical persistence timed out."));
    }, CHAT_RECOVERY_EVENT_TIMEOUT_MS);
    const onStored = (payload: unknown) => {
      const event = payload as Record<string, unknown>;
      const checkpoint = event.checkpoint as Record<string, unknown> | undefined;
      if (event.chat_id !== output.target_chat_id || checkpoint?.id !== output.subject_id) return;
      window.clearTimeout(timeout);
      webSocketService.off("chat_compression_checkpoint_stored", onStored);
      resolve(checkpoint);
    };
    webSocketService.on("chat_compression_checkpoint_stored", onStored);
  });
  await webSocketService.sendMessage("store_chat_compression_checkpoint", {
    chat_id: output.target_chat_id,
    checkpoint_id: output.subject_id,
    encrypted_summary: encryptedSummary,
    compressed_up_to_timestamp: content.compressed_up_to_timestamp,
    compressed_up_to_message_id: content.compressed_up_to_message_id ?? null,
    covered_message_ids: content.covered_message_ids ?? null,
    compressed_message_count: content.compressed_message_count,
    summary_token_estimate: content.summary_token_estimate,
    key_version: output.chat_key_version,
    created_at: Math.floor(Date.now() / 1000),
  });
  const checkpoint = await confirmation;
  if (checkpoint.encrypted_summary !== encryptedSummary
    || (checkpoint.compressed_up_to_message_id ?? null) !== (content.compressed_up_to_message_id ?? null)
    || JSON.stringify(checkpoint.covered_message_ids ?? null) !== JSON.stringify(content.covered_message_ids ?? null)) {
    throw new Error("Canonical checkpoint did not match recovered output.");
  }
  const acknowledged = await requestRecoveryEvent(
    "recovery_output_checkpoint_acknowledged", "recovery_output_ack_checkpoint", output.record_id,
    {
      protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION, record_id: output.record_id,
      encrypted_summary: encryptedSummary,
      compressed_up_to_message_id: content.compressed_up_to_message_id,
      covered_message_ids: content.covered_message_ids ?? null,
    },
  );
  if (acknowledged.state !== "ACKNOWLEDGED") throw new Error("Recovery checkpoint was not acknowledged.");
}

async function requestRecoveryEvent(
  responseType: string,
  requestType: string,
  jobId: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const generation = recoveryLifecycleGeneration;
  let lastTimeout: RecoveryEventTimeoutError | null = null;
  for (let retry = 0; retry <= CHAT_RECOVERY_EVENT_MAX_RETRIES; retry += 1) {
    assertRecoverySession(generation);
    if (!canRunRecovery()) throw new RecoveryForegroundDeferredError("Recovery paused until foreground discovery.");
    assertRecoverySession(generation);
    if (retry > 0) {
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          window.clearTimeout(timer);
          document.removeEventListener("visibilitychange", onBackground);
          window.removeEventListener("blur", onBackground);
        };
        const onBackground = () => {
          if (recoveryPageIsVisible()) return;
          stop();
          reject(new RecoveryForegroundDeferredError("Recovery retry paused while unfocused."));
        };
        const timer = window.setTimeout(() => { stop(); resolve(); }, CHAT_RECOVERY_RETRY_DELAY_MS);
        document.addEventListener("visibilitychange", onBackground);
        window.addEventListener("blur", onBackground);
      });
    }
    if (!canRunRecovery()) throw new RecoveryForegroundDeferredError("Recovery paused until foreground discovery.");
    assertRecoverySession(generation);
    const requestId = crypto.randomUUID();
    const waiter = waitForRecoveryEvent(
      responseType, jobId, requestId,
      CHAT_RECOVERY_EVENT_TIMEOUT_MS + (retry * CHAT_RECOVERY_RETRY_DELAY_MS),
    );
    try {
      if (canRunRecovery()) {
        await webSocketService.sendMessage(requestType, {
          ...payload,
          request_id: requestId,
        });
      } else waiter.cancel(new RecoveryForegroundDeferredError("Recovery paused until foreground discovery."));
    } catch (error) {
      waiter.cancel(error);
    }
    try {
      const response = await waiter.promise;
      await waitForForegroundDiscovery();
      assertRecoverySession(generation);
      return response;
    } catch (error) {
      if (!(error instanceof RecoveryEventTimeoutError)) throw error;
      lastTimeout = error;
      if (retry === CHAT_RECOVERY_EVENT_MAX_RETRIES) throw error;
    }
  }
  throw lastTimeout ?? new Error(`Recovery request failed for job ${jobId}`);
}

function encryptedRecoveryThinkingFields(
  message: Message,
  encrypted: Awaited<ReturnType<typeof chatDB.getEncryptedFields>>,
): Partial<Message> {
  return {
    ...(encrypted.encrypted_thinking_content === undefined ? {} : {
      encrypted_thinking_content: encrypted.encrypted_thinking_content,
    }),
    ...(encrypted.encrypted_thinking_signature === undefined ? {} : {
      encrypted_thinking_signature: encrypted.encrypted_thinking_signature,
    }),
    ...(message.has_thinking === undefined ? {} : { has_thinking: message.has_thinking }),
    ...(message.thinking_token_count === undefined ? {} : { thinking_token_count: message.thinking_token_count }),
  };
}

export async function handleRecoveryJobsAvailableImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { jobs?: AvailableRecoveryJob[] },
): Promise<void> {
  prepareRecoveryLifecycleImpl(serviceInstance);
  if (!payload.jobs?.length) return;
  if (import.meta.env.VITE_OPENMATES_RUST_CORE === "1") {
    const { signalReplyRecovery } = await import("./rustCore/send/rustReplySettled");
    for (const chatId of new Set(payload.jobs.map(job => job.chat_id))) if (chatId) signalReplyRecovery(chatId);
  }
  const generation = recoveryLifecycleGeneration;
  if (!canRunRecovery()) {
    for (const job of payload.jobs ?? []) if (job.job_id) {
      if (recoveryForegroundAcknowledged) foregroundDiscoveryJobs.set(job.job_id, job);
      else deferredRecoveryJobs.set(job.job_id, job);
    }
    return;
  }
  await waitForInitialSync(serviceInstance);
  if (generation !== recoveryLifecycleGeneration) return;
  await Promise.allSettled((payload.jobs ?? []).map(async (job) => {
    if (!job.job_id) return;
    if (recoveryJobsInProgress.has(job.job_id)) return recoveryJobSettlements.get(job.job_id);
    recoveryJobsInProgress.add(job.job_id);
    let settled!: (success: boolean) => void;
    recoveryJobSettlements.set(job.job_id, new Promise(resolve => { settled = resolve; }));
    let success = false;
    try {
      assertRecoverySession(generation);
      // A local synced/delivered row can still be browser-only if the user logs out
      // before sealed recovery reaches terminal persistence. The server job is the
      // durable idempotency boundary, so do not skip an available job based on IDB.
      await serviceInstance.requestChatContentBatch_FOR_HANDLERS_ONLY([job.chat_id]);
      const prerequisites = await waitForRecoveryPrerequisites(job);
      assertRecoverySession(generation);
      if (!prerequisites) {
        console.warn(
          `[ChatSyncService:Recovery] Recovery job ${job.job_id} prerequisites did not hydrate in time.`,
        );
        return;
      }
      const { chat, chatKey } = prerequisites;
      if (!(
        await ensureChatKeySafeForWrite(job.chat_id, chatKey, "completion recovery", {
          reportFailure: false,
        })
      )) return;

      const claim = await requestRecoveryEvent(
        "recovery_job_claimed",
        "recovery_job_claim",
        job.job_id,
        {
          protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION,
          job_id: job.job_id,
        },
      );
      assertRecoverySession(generation);

      const claimMatchesJob =
        claim.chat_id === job.chat_id &&
        claim.turn_id === job.turn_id &&
        claim.assistant_message_id === job.assistant_message_id &&
        claim.chat_key_version === job.chat_key_version;
      if (claim.state === "TERMINAL" && claimMatchesJob) {
        await serviceInstance.requestChatContentBatch_FOR_HANDLERS_ONLY([job.chat_id]);
        const terminalMessage = await chatDB.getMessage(job.assistant_message_id);
        const terminalChat = terminalMessage?.chat_id === job.chat_id
          ? await refreshRecoveryChatVersion(chat)
          : null;
        if (terminalChat) {
          const currentChat = await chatDB.getChat(job.chat_id);
          await chatDB.updateChat(RUST_SYNC_BUILD
            ? await (await rustRecoveryPolicy()).chatAfterRecoveredReply(currentChat, terminalChat, terminalChat.messages_v, Math.floor(Date.now() / 1000))
            : chatAfterRecoveredReply(currentChat, terminalChat, terminalChat.messages_v, Math.floor(Date.now() / 1000)));
          completePersonalChatTurn(job.chat_id, job.turn_id, terminalChat.messages_v);
          if (generation === recoveryLifecycleGeneration) noteHydratedRecoveryTurn(serviceInstance, job.chat_id, job.turn_id);
          success = true;
        } else {
          failMatchingPersonalChatTurn(job.chat_id, job.turn_id, new Error('Terminal reply has not hydrated locally.'));
        }
        const taskInfo = serviceInstance.activeAITasks?.get(job.chat_id);
        if (taskInfo && taskInfo.taskId === job.assistant_message_id) {
          serviceInstance.activeAITasks?.delete(job.chat_id);
        }
        aiTypingStore.clearTyping(job.chat_id, job.assistant_message_id);
        serviceInstance.dispatchEvent(new CustomEvent("aiTaskEnded", {
          detail: {
            chatId: job.chat_id,
            taskId: job.assistant_message_id,
            userMessageId: taskInfo?.taskId === job.assistant_message_id
              ? taskInfo.userMessageId || undefined : undefined,
            status: "completed",
          },
        }));
        return;
      }
      if (
        claim.state !== "LEASED" ||
        typeof claim.lease_token !== "string" ||
        typeof claim.lease_generation !== "number" ||
        typeof claim.sealed_payload !== "string" ||
        !claimMatchesJob
      ) {
        throw new Error(`Recovery job ${job.job_id} returned invalid lease or identity data.`);
      }

      const recoveryKeypair = await deriveChatCompletionRecoveryKeypair(
        encodeRecoveryChatKey(chatKey),
        job.chat_id,
        job.chat_key_version,
      );
      const plaintext = await openChatCompletionRecoveryEnvelope(
        JSON.parse(claim.sealed_payload) as ChatCompletionRecoveryEnvelope,
        {
          recoveryPrivateKey: recoveryKeypair.privateKey,
          ownerId: chat.user_id,
          chatId: job.chat_id,
          turnId: job.turn_id,
          jobId: job.job_id,
          assistantMessageId: job.assistant_message_id,
          keyVersion: job.chat_key_version,
        },
      );
      const recovered = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(plaintext),
      ) as Record<string, unknown>;
      if (
        recovered.job_id !== job.job_id ||
        recovered.chat_id !== job.chat_id ||
        recovered.turn_id !== job.turn_id ||
        recovered.assistant_message_id !== job.assistant_message_id ||
        recovered.key_version !== job.chat_key_version ||
        typeof recovered.content !== "string" ||
        (recovered.category !== null && typeof recovered.category !== "string") ||
        (recovered.model_name !== null && typeof recovered.model_name !== "string")
      ) {
        throw new Error(`Recovery job ${job.job_id} plaintext identity did not match its lease.`);
      }

      const existingAssistantMessage = await chatDB.getMessage(job.assistant_message_id);
      const linkedUserMessageId = existingAssistantMessage?.role === "assistant"
        ? existingAssistantMessage.user_message_id
        : undefined;
      const now = Math.floor(Date.now() / 1000);
      // Keep a previously rendered timestamp or the matched final marker. A
      // cold client uses the durable job creation time, never its takeover time.
      const discoveredCreatedAt = Number.isSafeInteger(job.created_at) && job.created_at! > 0 ? job.created_at : undefined;
      const existingCreatedAt = existingAssistantMessage?.role === 'assistant' && existingAssistantMessage.chat_id === job.chat_id
        && Number.isSafeInteger(existingAssistantMessage.created_at) && existingAssistantMessage.created_at > 0
        ? existingAssistantMessage.created_at : undefined;
      const assistantCreatedAt = existingCreatedAt ?? recoveryFinalTimestamp(job.chat_id, job.assistant_message_id, job.job_id, job.turn_id)
        ?? discoveredCreatedAt ?? await waitForRecoveryFinalTimestamp(
        job.chat_id, job.assistant_message_id, job.job_id, job.turn_id,
      ) ?? now;
      assertRecoverySession(generation);
      const aiMessage = {
        message_id: job.assistant_message_id,
        chat_id: job.chat_id,
        role: "assistant",
        content: recovered.content,
        ...(RUST_UPDATES_POLICY
          ? await (await rustUpdatesPolicy()).recoveredThinkingFields(recovered)
          : recoveredThinkingFields(recovered)),
        category: recovered.category ?? undefined,
        model_name: recovered.model_name ?? undefined,
        status: "synced",
        created_at: assistantCreatedAt,
      } as Message;
      const encryptedFields = await chatDB.getEncryptedFields(aiMessage, job.chat_id);
      assertRecoverySession(generation);
      const persistRecoveredMessage = (expectedMessagesV: number) => requestRecoveryEvent(
        "recovery_job_persisted",
        "recovery_job_persist",
        job.job_id,
        {
          protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION,
          job_id: job.job_id,
          lease_token: claim.lease_token,
          lease_generation: claim.lease_generation,
          expected_messages_v: expectedMessagesV,
          encrypted_assistant_message: {
            client_message_id: job.assistant_message_id,
            chat_id: job.chat_id,
            role: "assistant",
            encrypted_content: encryptedFields.encrypted_content,
            encrypted_sender_name: encryptedFields.encrypted_sender_name,
            encrypted_category: encryptedFields.encrypted_category,
            encrypted_model_name: encryptedFields.encrypted_model_name,
            ...encryptedRecoveryThinkingFields(aiMessage, encryptedFields),
            created_at: assistantCreatedAt,
            updated_at: now,
          },
        },
      );

      // A local optimistic counter and a concurrent system append can each race
      // this completion. Retry only the version CAS, retaining its sealed lease
      // and ciphertext, under this browser session/socket/foreground authority.
      const recoveryConnection = webSocketService.getConnectionForSend();
      const originalChat = { ...chat };
      let persistBaseChat = originalChat;
      let persistedResult: Record<string, unknown>;
      const assertPersistenceAuthority = () => {
        assertRecoverySession(generation);
        if (webSocketService.getConnectionForSend() !== recoveryConnection) {
          throw new RecoverySessionEndedError("Recovery connection changed.");
        }
        if (!canRunRecovery()) throw new RecoveryForegroundDeferredError("Recovery paused until foreground discovery.");
      };
      for (let attempt = 0; ; attempt += 1) {
        assertPersistenceAuthority();
        try {
          persistedResult = await persistRecoveredMessage(persistBaseChat.messages_v);
          assertPersistenceAuthority();
          break;
        } catch (error) {
          assertPersistenceAuthority();
          if (!(error instanceof RecoveryProtocolError) || error.code !== "version_conflict" || attempt >= 3) throw error;
          const refreshedChat = await refreshRecoveryChatVersion(persistBaseChat);
          assertPersistenceAuthority();
          if (!refreshedChat || refreshedChat.chat_id !== originalChat.chat_id ||
              !Number.isSafeInteger(refreshedChat.messages_v) || refreshedChat.messages_v < 0) throw error;
          // Only the authoritative counter may replace captured owner/scope.
          persistBaseChat = { ...originalChat, messages_v: refreshedChat.messages_v };
        }
      }
      if (
        persistedResult.state !== "TERMINAL" ||
        (persistedResult.committed_messages_v !== undefined &&
          (typeof persistedResult.committed_messages_v !== "number" ||
            !Number.isSafeInteger(persistedResult.committed_messages_v)))
      ) {
        throw new Error(`Recovery job ${job.job_id} persistence acknowledgement was invalid.`);
      }
      assertRecoverySession(generation);

      // An idempotent terminal receipt may omit the version. Read the
      // authoritative value rather than guessing from an optimistic local row.
      if (typeof persistedResult.committed_messages_v !== "number") {
        const refreshedChat = await refreshRecoveryChatVersion(persistBaseChat);
        if (!refreshedChat) throw new Error(`Recovery job ${job.job_id} has no authoritative version.`);
        persistBaseChat = refreshedChat;
      }

      await chatDB.saveMessage(aiMessage);
      const committedVersion = typeof persistedResult.committed_messages_v === "number"
        ? persistedResult.committed_messages_v : persistBaseChat.messages_v;
      const currentChat = await chatDB.getChat(job.chat_id);
      const updatedChat = RUST_SYNC_BUILD
        ? await (await rustRecoveryPolicy()).chatAfterRecoveredReply(currentChat, persistBaseChat, committedVersion, now)
        : chatAfterRecoveredReply(currentChat, persistBaseChat, committedVersion, now);
      await chatDB.updateChat(updatedChat);
      completePersonalChatTurn(job.chat_id, job.turn_id, committedVersion);
      if (generation === recoveryLifecycleGeneration) noteHydratedRecoveryTurn(serviceInstance, job.chat_id, job.turn_id);
      const taskInfo = serviceInstance.activeAITasks?.get(job.chat_id);
      const taskMatchesRecoveryMessage = taskInfo?.taskId === job.assistant_message_id;
      if (taskMatchesRecoveryMessage) {
        serviceInstance.activeAITasks?.delete(job.chat_id);
      }
      aiTypingStore.clearTyping(job.chat_id, job.assistant_message_id);
      // A reply this device already showed (it streamed here before a reload or
      // hang-up) is completed quietly, not announced as new.
      const shownBefore = existingAssistantMessage?.role === "assistant" &&
        !!(existingAssistantMessage.content || existingAssistantMessage.encrypted_content);
      if (announceChatMessageOnce(job.chat_id, job.assistant_message_id, isChatVisiblyActive(job.chat_id) || shownBefore) &&
        !updatedChat.is_sub_chat && !updatedChat.parent_id) {
        unreadMessagesStore.incrementUnread(job.chat_id, job.assistant_message_id);
        noteChatMessageCard("recovery", job.chat_id);
        const previewStarted = Date.now();
        const preview = RUST_UPDATES_POLICY
          ? await (await rustUpdatesPolicy()).messagePreview(recovered.content)
          : messagePreview(recovered.content);
        notificationStore.chatMessage(
          job.chat_id,
          updatedChat.title || "New message",
          preview,
          undefined,
          (recovered.category as string | null) || updatedChat.category || undefined,
        );
        console.info("[Notifications] Chat notice raised", { source: "recovery", chatID: job.chat_id, previewMs: Date.now() - previewStarted });
      }
      serviceInstance.dispatchEvent(
        new CustomEvent("chatUpdated", {
          detail: {
            chat_id: job.chat_id,
            chat: updatedChat,
            newMessage: aiMessage,
            type: "recovery_job_persisted",
            messagesUpdated: true,
          },
        }),
      );
      serviceInstance.dispatchEvent(
        new CustomEvent("aiTaskEnded", {
          detail: {
            chatId: job.chat_id,
            taskId: taskMatchesRecoveryMessage ? taskInfo.taskId : undefined,
            userMessageId: linkedUserMessageId ?? (taskMatchesRecoveryMessage ? taskInfo.userMessageId : undefined),
            status: "completed",
          },
        }),
      );
      success = true;
    } catch (error) {
      if (error instanceof RecoverySessionEndedError) return;
      if (error instanceof RecoveryForegroundDeferredError) {
        deferredRecoveryJobs.set(job.job_id, job);
        return;
      }
      if (error instanceof RecoveryStaleJobError) {
        console.debug(
          `[ChatSyncService:Recovery] Ignoring stale recovery job ${job.job_id}:`,
          error.message,
        );
        return;
      }
      console.error(`[ChatSyncService:Recovery] Failed recovery job ${job.job_id}:`, error);
      failMatchingPersonalChatTurn(job.chat_id, job.turn_id, error);
    } finally {
      settled(success);
      recoveryJobsInProgress.delete(job.job_id);
      if (recoveryJobSettlements.size > 256) {
        const oldest = [...recoveryJobSettlements.keys()].find(id => !recoveryJobsInProgress.has(id));
        if (oldest) recoveryJobSettlements.delete(oldest);
      }
    }
  }));
}

let recoveryOutputPageQueue: Promise<void> = Promise.resolve();

export function handleRecoveryOutputsAvailableImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { outputs?: AvailableRecoveryOutput[] },
): Promise<void> {
  prepareRecoveryLifecycleImpl(serviceInstance);
  const generation = recoveryLifecycleGeneration;
  if (!canRunRecovery()) {
    for (const output of payload.outputs ?? []) if (output.record_id) {
      if (recoveryForegroundAcknowledged) foregroundDiscoveryOutputs.set(output.record_id, output);
      else deferredRecoveryOutputs.set(output.record_id, output);
    }
    return Promise.resolve();
  }
  const pending = recoveryOutputPageQueue.then(() => {
    if (generation !== recoveryLifecycleGeneration) return;
    return processRecoveryOutputsAvailable(serviceInstance, payload, generation);
  });
  recoveryOutputPageQueue = pending.catch((error) => {
    console.error("[ChatSyncService:Recovery] Output discovery page failed:", error);
  });
  return pending;
}

async function processRecoveryOutputsAvailable(
  serviceInstance: ChatSynchronizationService,
  payload: { outputs?: AvailableRecoveryOutput[] },
  generation: number,
): Promise<void> {
  assertRecoverySession(generation);
  await waitForInitialSync(serviceInstance);
  if (generation !== recoveryLifecycleGeneration) return;
  const outputOrder: Record<RecoveryOutputKind, number> = {
    message: 0, embed: 1, diff: 2, summary: 3, checkpoint: 4,
  };
  for (const output of [...(payload.outputs ?? [])].sort((a, b) =>
    outputOrder[a.output_kind] - outputOrder[b.output_kind]
    || (a.output_kind === "message" && b.output_kind === "message"
      ? Number(a.message_role !== "user") - Number(b.message_role !== "user") : 0)
    || a.output_version - b.output_version)) {
    await (async () => {
    if (!output.record_id || recoveryOutputsInProgress.has(output.record_id)) return;
    const acknowledgedOutput = acknowledgedRecoveryOutputs.get(output.record_id);
    if (acknowledgedOutput && sameRecoveryOutput(acknowledgedOutput, output)) return;
    recoveryOutputsInProgress.add(output.record_id);
    let canonicalRetryContext: { ownerId: string; keyFingerprint: string } | null = null;
    try {
      assertRecoverySession(generation);
      const rootChat = await chatDB.getChat(output.root_chat_id);
      const rootKey = await chatKeyManager.getKey(output.root_chat_id);
      if (!rootChat || !rootKey) return;
      const localTeamHash = rootChat.team_id ? await computeSHA256(rootChat.team_id) : null;
      if (localTeamHash !== (output.root_hashed_team_id ?? null)) {
        throw new Error("Recovery Team key context does not match the sealed output scope.");
      }
      const ownerId = rootChat.user_id || (await userDB.getUserProfile())?.user_id;
      if (!ownerId || !await ensureChatKeySafeForWrite(output.root_chat_id, rootKey, "output recovery", { reportFailure: false })) return;
      const result = await requestRecoveryEvent(
        "recovery_output_ready", "recovery_output_get", output.record_id,
        { protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION, record_id: output.record_id },
      );
      assertRecoverySession(generation);
      if (result.record_id !== output.record_id || result.root_chat_id !== output.root_chat_id
        || (result.root_hashed_team_id ?? null) !== (output.root_hashed_team_id ?? null)
        || result.target_chat_id !== output.target_chat_id || result.turn_id !== output.turn_id
        || result.subject_id !== output.subject_id || result.output_kind !== output.output_kind
        || result.output_version !== output.output_version || result.chat_key_version !== output.chat_key_version
        || result.message_role !== output.message_role
        || typeof result.sealed_payload !== "string" || !Number.isSafeInteger(result.messages_v)) {
        throw new Error("Recovery output identity or payload did not match its index.");
      }
      const keypair = await deriveChatCompletionRecoveryKeypair(
        encodeRecoveryChatKey(rootKey), output.root_chat_id, output.chat_key_version,
      );
      const plaintext = await openRecoveryOutputEnvelope(
        JSON.parse(result.sealed_payload) as ChatCompletionRecoveryEnvelope,
        {
          recoveryPrivateKey: keypair.privateKey,
          ownerId, rootChatId: output.root_chat_id, targetChatId: output.target_chat_id,
          turnId: output.turn_id, recordId: output.record_id, subjectId: output.subject_id,
          outputKind: output.output_kind, outputVersion: output.output_version, keyVersion: output.chat_key_version,
        },
      );
      const recovered = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)) as Record<string, unknown>;
      const content = recovered.content as Record<string, unknown>;
      if (recovered.record_id !== output.record_id || recovered.target_chat_id !== output.target_chat_id
        || recovered.subject_id !== output.subject_id || recovered.output_kind !== output.output_kind
        || recovered.output_version !== output.output_version || !content || typeof content !== "object") {
        throw new Error("Recovery output plaintext failed identity validation.");
      }
      chatKeyManager.injectKey(output.target_chat_id, rootKey, "master_key");
      const encryptedChatKey = typeof result.encrypted_chat_key === "string" && result.encrypted_chat_key
        ? result.encrypted_chat_key : await encryptChatKeyWithMasterKey(rootKey);
      if (!encryptedChatKey) throw new Error("Could not wrap child recovery chat key.");
      const now = Math.floor(Date.now() / 1000);
      const encryptedTitle = typeof result.encrypted_title === "string" && result.encrypted_title
        ? result.encrypted_title : await encryptWithChatKey("Sub-chat", rootKey);
      let childChat = await chatDB.getChat(output.target_chat_id);
      if (!childChat) {
        childChat = {
          chat_id: output.target_chat_id,
          parent_id: typeof result.parent_id === "string" ? result.parent_id : output.root_chat_id,
          is_sub_chat: true, title: "Sub-chat", encrypted_title: encryptedTitle,
          encrypted_chat_key: encryptedChatKey, messages_v: result.messages_v as number,
          title_v: 0, unread_count: 0, user_id: ownerId, team_id: rootChat.team_id,
          created_at: now, updated_at: now, last_edited_overall_timestamp: now,
        } as Chat;
        await chatDB.addChat(childChat);
      }
      if (!await ensureChatKeySafeForWrite(output.target_chat_id, rootKey, "child output recovery", { reportFailure: false })) return;
      assertRecoverySession(generation);
      if (output.output_kind === "embed" || output.output_kind === "diff") {
        canonicalRetryContext = { ownerId, keyFingerprint: computeKeyFingerprint(rootKey) };
        await withCanonicalEmbedWrite(output.subject_id, async (lease) => {
          // Image child revisions (version N+1) are verified by the Rust core.
          const canonicalReceipt = await recoveredChildRevisionReceipt(serviceInstance, lease, output, content)
            ?? await persistRecoveredEmbed(output, content, rootKey, ownerId);
          const acknowledged = await requestRecoveryEvent(
            "recovery_output_embed_acknowledged", "recovery_output_ack_embed", output.record_id,
            { protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION, record_id: output.record_id,
              canonical_digest: canonicalReceipt.digest, canonical_source: canonicalReceipt.source },
          );
          if (acknowledged.state !== "ACKNOWLEDGED") throw new Error("Recovered embed was not acknowledged.");
          markAcknowledgedRecoveredEmbed(lease, output.target_chat_id, output.output_version);
        });
        assertRecoverySession(generation);
        if (output.output_kind === "embed" && output.output_version > 1) {
          // The typed ACK has released the per-embed lease. A streamed next revision
          // operation queued behind the old head can now verify and adopt
          // this canonical version without sending a competing ciphertext.
          void import("./embedSenders").then(({ flushPendingEmbedOperations }) =>
            flushPendingEmbedOperations()).catch((error) => {
              console.error("[ChatSyncService:Recovery] Queued embed reconciliation failed:", error);
            });
        }
        if (output.output_kind === "embed" && rememberRecentCanonicalIdentity(
          acknowledgedCanonicalParents, parentIdentity(output, output.subject_id),
          (identity) => [...pendingCanonicalRetries.values()].some((retry) =>
            !!retry.parentEmbedId && parentIdentity(retry.output, retry.parentEmbedId) === identity))) {
          void retryHydratedCanonicalOutputs(serviceInstance, output.root_chat_id, output.turn_id).catch((error) => {
            console.error("[ChatSyncService:Recovery] Parent-ready retry scheduling failed:", error);
          });
        }
        serviceInstance.dispatchEvent(new CustomEvent("embedUpdated", {
          detail: { embed_id: output.subject_id, chat_id: output.target_chat_id,
            status: "finished", version_number: output.output_version, isProcessing: false },
        }));
        rememberAcknowledgedRecoveryOutput(output, generation);
        return;
      }
      if (output.output_kind === "checkpoint") {
        if (typeof content.summary_content !== "string") throw new Error("Recovery checkpoint summary was invalid.");
        await storeRecoveredCheckpoint(output, content, await encryptWithChatKey(content.summary_content, rootKey));
        rememberAcknowledgedRecoveryOutput(output, generation);
        return;
      }
      if (output.output_kind === "summary") {
        if (typeof content.summary !== "string" || !Number.isSafeInteger(result.metadata_v)) {
          throw new Error("Recovery summary content or version was invalid.");
        }
        const generatedMetadata: Record<string, unknown> = {};
        if (content.source_metadata_v !== undefined) {
          if (!Number.isSafeInteger(content.source_metadata_v) || Number(content.source_metadata_v) < 0
            || content.summary.length > 1000) throw new Error("Recovery metadata source or summary was invalid.");
          generatedMetadata.source_metadata_v = content.source_metadata_v;
          for (const [field, limit] of [["title", 200], ["category", 100], ["icon", 100]] as const) {
            if (content[field] === undefined) continue;
            if (typeof content[field] !== "string" || !content[field] || content[field].length > limit) {
              throw new Error("Recovery generated metadata was invalid.");
            }
            generatedMetadata[`encrypted_${field}`] = await encryptWithChatKey(content[field], rootKey);
          }
        }
        const encryptedSummary = await encryptWithChatKey(content.summary, rootKey);
        const persistSummary = (version: number) => requestRecoveryEvent(
          "recovery_output_summary_persisted", "recovery_output_persist_summary", output.record_id,
          {
            protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION, record_id: output.record_id,
            expected_metadata_v: version, encrypted_summary: encryptedSummary, ...generatedMetadata,
          },
        );
        let persistedSummary: Record<string, unknown>;
        try {
          persistedSummary = await persistSummary(result.metadata_v as number);
        } catch (error) {
          if (!(error instanceof RecoveryProtocolError) || error.code !== "version_conflict") throw error;
          const refreshed = await requestRecoveryEvent(
            "recovery_output_ready", "recovery_output_get", output.record_id,
            { protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION, record_id: output.record_id },
          );
          if (!Number.isSafeInteger(refreshed.metadata_v)) throw error;
          persistedSummary = await persistSummary(refreshed.metadata_v as number);
        }
        if (persistedSummary.state !== "ACKNOWLEDGED") throw new Error("Recovery summary was not acknowledged.");
        rememberAcknowledgedRecoveryOutput(output, generation);
        if (persistedSummary.superseded === true) return;
        const latestChildChat = await chatDB.getChat(output.target_chat_id) || childChat;
        if (Math.max(latestChildChat.metadata_v || 0, latestChildChat.title_v || 0)
          > Number(persistedSummary.committed_metadata_v)) return;
        const appliedFields = new Set(Array.isArray(persistedSummary.applied_fields)
          ? persistedSummary.applied_fields : ["encrypted_chat_summary", ...Object.keys(generatedMetadata)]);
        const encryptedFields = Object.fromEntries([
          ...Object.entries(generatedMetadata), ["encrypted_chat_summary", encryptedSummary],
        ].filter(([field]) => field.startsWith("encrypted_") && appliedFields.has(field)));
        const updatedChat = {
          ...latestChildChat, ...encryptedFields,
          ...(appliedFields.has("encrypted_title") && typeof content.title === "string" ? { title: content.title } : {}),
          ...(appliedFields.has("encrypted_category") && typeof content.category === "string" ? { category: content.category } : {}),
          ...(appliedFields.has("encrypted_icon") && typeof content.icon === "string" ? { icon: content.icon } : {}),
          ...(appliedFields.has("encrypted_chat_summary") ? { chat_summary: content.summary } : {}),
          metadata_v: persistedSummary.committed_metadata_v as number,
          title_v: typeof persistedSummary.committed_title_v === "number"
            ? persistedSummary.committed_title_v : latestChildChat.title_v,
          updated_at: now,
        };
        await chatDB.updateChat(updatedChat);
        serviceInstance.dispatchEvent(new CustomEvent("chatUpdated", {
          detail: { chat_id: output.target_chat_id, chat: updatedChat, type: "child_metadata_recovered" },
        }));
        window.dispatchEvent(new CustomEvent("localChatListChanged", {
          detail: { chat_id: childChat.parent_id || output.root_chat_id, parent_id: childChat.parent_id },
        }));
        return;
      }
      if (typeof content.content !== "string"
        || (output.message_role !== "user" && output.message_role !== "assistant")
        || content.role !== output.message_role
        || (content.category !== null && typeof content.category !== "string")
        || (content.model_name !== null && typeof content.model_name !== "string")) {
        throw new Error("Recovery message content was invalid.");
      }
      const messageCreatedAt = Number.isSafeInteger(content.created_at)
        ? content.created_at as number : now;
      const aiMessage = {
        message_id: output.subject_id, chat_id: output.target_chat_id, role: output.message_role,
        content: content.content,
        ...(RUST_UPDATES_POLICY
          ? await (await rustUpdatesPolicy()).recoveredThinkingFields(content)
          : recoveredThinkingFields(content)),
        category: content.category ?? undefined,
        model_name: content.model_name ?? undefined, status: "synced", created_at: messageCreatedAt,
      } as Message;
      const encryptedFields = await chatDB.getEncryptedFields(aiMessage, output.target_chat_id);
      const persist = (version: number) => requestRecoveryEvent(
        "recovery_output_persisted", "recovery_output_persist_message", output.record_id,
        {
          protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION, record_id: output.record_id,
          expected_messages_v: version,
          ...(result.encrypted_chat_key ? {} : { encrypted_chat_key: encryptedChatKey, encrypted_title: encryptedTitle }),
          [output.message_role === "user" ? "encrypted_user_message" : "encrypted_assistant_message"]: {
            client_message_id: output.subject_id, chat_id: output.target_chat_id,
            role: output.message_role, encrypted_content: encryptedFields.encrypted_content,
            encrypted_sender_name: encryptedFields.encrypted_sender_name,
            encrypted_category: encryptedFields.encrypted_category,
            encrypted_model_name: encryptedFields.encrypted_model_name,
            ...encryptedRecoveryThinkingFields(aiMessage, encryptedFields),
            created_at: messageCreatedAt, updated_at: now,
          },
        },
      );
      let persisted: Record<string, unknown>;
      try {
        persisted = await persist(result.messages_v as number);
      } catch (error) {
        if (!(error instanceof RecoveryProtocolError) || error.code !== "version_conflict") throw error;
        const refreshed = await requestRecoveryEvent(
          "recovery_output_ready", "recovery_output_get", output.record_id,
          { protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION, record_id: output.record_id },
        );
        if (!Number.isSafeInteger(refreshed.messages_v)) throw error;
        persisted = await persist(refreshed.messages_v as number);
      }
      if (persisted.state !== "ACKNOWLEDGED") throw new Error("Recovery output was not acknowledged.");
      await chatDB.saveMessage(aiMessage);
      await chatDB.updateChat({
        ...childChat, messages_v: persisted.committed_messages_v as number,
        updated_at: now, last_edited_overall_timestamp: now,
      });
      serviceInstance.dispatchEvent(new CustomEvent("chatUpdated", {
        detail: { chat_id: output.target_chat_id, newMessage: aiMessage, type: "recovery_output_persisted", messagesUpdated: true },
      }));
      rememberAcknowledgedRecoveryOutput(output, generation);
    } catch (error) {
      if (error instanceof RecoverySessionEndedError) return;
      if (error instanceof RecoveryForegroundDeferredError) {
        deferredRecoveryOutputs.set(output.record_id, output);
        return;
      }
      let waitsForParent = false;
      if ((error instanceof RecoveryCanonicalTransientError || error instanceof RecoveryParentVisibilityDeferredError) && canonicalRetryContext
        && !consumedCanonicalRetries.has(output.record_id)
        && pendingCanonicalRetries.size < MAX_PENDING_CANONICAL_RETRIES
        && generation === recoveryLifecycleGeneration) {
        pendingCanonicalRetries.set(output.record_id, { output, ...canonicalRetryContext, generation,
          ...(error instanceof RecoveryParentVisibilityDeferredError ? { parentEmbedId: error.parentEmbedId } : {}),
        });
        waitsForParent = error instanceof RecoveryParentVisibilityDeferredError;
      }
      // A child embed that arrived before its parent is queued and retried once the
      // parent is acknowledged: an expected order, not a failed recovery.
      if (waitsForParent) console.debug("[ChatSyncService:Recovery] Child output waits for its parent:", {
        record_id: output.record_id, root_chat_id: output.root_chat_id, turn_id: output.turn_id,
      });
      else if (!(error instanceof RecoveryStaleJobError)) console.error("[ChatSyncService:Recovery] Output recovery failed:", {
        record_id: output.record_id, root_chat_id: output.root_chat_id, turn_id: output.turn_id,
      }, error);
    } finally {
      recoveryOutputsInProgress.delete(output.record_id);
      // Completion may have hydrated while the failed canonical request was in flight.
      if (pendingCanonicalRetries.has(output.record_id)) {
        void retryHydratedCanonicalOutputs(serviceInstance, output.root_chat_id, output.turn_id).catch((error) => {
          console.error("[ChatSyncService:Recovery] Canonical retry scheduling failed:", error);
        });
      }
    }
    })();
  }
}


interface AvailableMetadataJob {
  job_id: string;
  chat_id: string;
  task_id: string;
  stage: "initial" | "postprocessing";
  chat_key_version: number;
}

const METADATA_ENCRYPTED_FIELDS = {
  title: "encrypted_title", summary: "encrypted_chat_summary",
  category: "encrypted_category", icon: "encrypted_icon",
} as const;

/** Only server-accepted ciphertext becomes a generated navigation update. */
export async function handleMetadataJobsAvailableImpl(
  serviceInstance: ChatSynchronizationService,
  payload: { jobs?: AvailableMetadataJob[] },
): Promise<void> {
  metadataRecoveryObserved = true;
  prepareRecoveryLifecycleImpl(serviceInstance);
  const generation = recoveryLifecycleGeneration;
  const workspace = getWorkspaceCacheIdentity();
  const epoch = getWorkspaceCacheEpoch();
  const current = () => generation === recoveryLifecycleGeneration
    && workspace === getWorkspaceCacheIdentity() && epoch === getWorkspaceCacheEpoch();
  // Durable jobs are rediscovered on reconnect and after foreground discovery.
  if (!canRunRecovery() || !Array.isArray(payload.jobs)) return;
  await waitForInitialSync(serviceInstance);
  if (!current()) return;
  await Promise.allSettled(payload.jobs.slice(0, 100).map(async job => {
    if (!job || typeof job.job_id !== "string" || typeof job.chat_id !== "string"
      || typeof job.task_id !== "string" || !["initial", "postprocessing"].includes(job.stage)
      || !Number.isSafeInteger(job.chat_key_version) || job.chat_key_version < 1
      || metadataJobsInProgress.has(job.job_id)) return;
    metadataJobsInProgress.add(job.job_id);
    // Capture the local CAS baseline only after earlier metadata receipts for
    // this chat have been applied, including work from another discovery page.
    const previous = metadataChatQueues.get(job.chat_id) ?? Promise.resolve();
    const queued = previous.catch(() => {}).then(async () => {
      try {
        if (!current()) return;
        await serviceInstance.requestChatContentBatch_FOR_HANDLERS_ONLY([job.chat_id]);
        if (!current()) return;
        const prerequisites = await waitForRecoveryPrerequisites(job);
        if (!current() || !prerequisites) return;
        const { chat, chatKey } = prerequisites;
        if (chat.team_id || !chat.encrypted_chat_key) return;
        const profile = await userDB.getUserProfile();
        if (!current() || profile?.user_id !== chat.user_id) return;
        const fingerprint = computeKeyFingerprint(chatKey);
        const keyIsCurrent = async () => {
          const [latest, key] = await Promise.all([chatDB.getChat(job.chat_id), chatKeyManager.getKey(job.chat_id)]);
          return current() && latest?.user_id === chat.user_id && !latest?.team_id
            && latest?.encrypted_chat_key === chat.encrypted_chat_key
            && !!key && computeKeyFingerprint(key) === fingerprint;
        };
        if (!(await ensureChatKeySafeForWrite(job.chat_id, chatKey, "metadata recovery", { reportFailure: false }))
          || !(await keyIsCurrent())) return;
        const claim = await requestRecoveryEvent("metadata_job_claimed", "metadata_job_claim", job.job_id,
          { protocol_version: 1, job_id: job.job_id });
        const matches = (value: Record<string, unknown>) => value.job_id === job.job_id
          && value.chat_id === job.chat_id && value.task_id === job.task_id
          && value.stage === job.stage && value.chat_key_version === job.chat_key_version;
        if (!current() || !matches(claim)) return;
        if (claim.state !== "AVAILABLE") {
          if (claim.state === "TERMINAL") await serviceInstance.requestChatContentBatch_FOR_HANDLERS_ONLY([job.chat_id]);
          return;
        }
        if (typeof claim.sealed_payload !== "string" || !Array.isArray(claim.encrypted_fields)) return;
        const keypair = await deriveChatCompletionRecoveryKeypair(encodeRecoveryChatKey(chatKey), job.chat_id, job.chat_key_version);
        const metadata = await openChatMetadataRecoveryEnvelope(JSON.parse(claim.sealed_payload), {
          recoveryPrivateKey: keypair.privateKey, ownerId: chat.user_id, chatId: job.chat_id,
          taskId: job.task_id, jobId: job.job_id, stage: job.stage, keyVersion: job.chat_key_version,
        });
        const fields = Object.entries(metadata).map(([field, value]) =>
          [METADATA_ENCRYPTED_FIELDS[field as keyof typeof METADATA_ENCRYPTED_FIELDS], value] as const);
        if (claim.encrypted_fields.length !== fields.length
          || fields.some(([field]) => !(claim.encrypted_fields as unknown[]).includes(field))) return;
        const encrypted = Object.fromEntries(await Promise.all(fields.map(async ([field, value]) => {
          const ciphertext = await encryptWithChatKey(value, chatKey);
          if (!ciphertext) throw new Error("Metadata encryption failed");
          return [field, ciphertext];
        })));
        if (!(await keyIsCurrent())) return;
        const receipt = await requestRecoveryEvent("metadata_job_persisted", "metadata_job_persist", job.job_id, {
          protocol_version: 1, job_id: job.job_id, chat_key_version: job.chat_key_version,
          wrapped_chat_key: chat.encrypted_chat_key, encrypted_metadata: encrypted,
        });
        if (!matches(receipt) || !(await keyIsCurrent()) || receipt.state !== "TERMINAL") return;
        const accepted = receipt.encrypted_metadata;
        const versions = receipt.versions as Record<string, unknown> | undefined;
        if (!accepted || typeof accepted !== "object" || Array.isArray(accepted)
          || !versions || !Number.isSafeInteger(versions.metadata_v) || Number(versions.metadata_v) < 0
          || !Number.isSafeInteger(versions.title_v) || Number(versions.title_v) < 0
          || Object.entries(accepted).some(([field, value]) =>
            !Object.values(METADATA_ENCRYPTED_FIELDS).includes(field as typeof METADATA_ENCRYPTED_FIELDS.title)
            || typeof value !== "string" || !value)) return;
        const saved = await persistGeneratedChatMetadata(chatDB, chat, {
          ...accepted, metadata_v: Number(versions.metadata_v), title_v: Number(versions.title_v),
        }, current);
        if (!saved || !current()) return;
        chatMetadataCache.invalidateChat(job.chat_id);
        serviceInstance.dispatchEvent(new CustomEvent("chatUpdated", {
          detail: { chat_id: job.chat_id, type: "post_processing_metadata", chat: saved },
        }));
      } catch {
        // Optional navigation metadata remains recoverable; paid reply delivery proceeds.
        console.warn("[ChatSyncService:Recovery] Metadata job remains pending.");
      } finally {
        if (generation === recoveryLifecycleGeneration) metadataJobsInProgress.delete(job.job_id);
      }
    });
    metadataChatQueues.set(job.chat_id, queued);
    try {
      await queued;
    } finally {
      if (metadataChatQueues.get(job.chat_id) === queued) metadataChatQueues.delete(job.chat_id);
    }
  }));
}
