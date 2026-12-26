/** Voice is an input mode of an ordinary encrypted chat turn. */
import type { Message, VoiceHeardBoundary } from '../types/chat';
import { get } from 'svelte/store';
import { chatDB } from './db';
import { getWorkspaceCacheIdentity } from './workspaceQueryCache';
import { getWorkspaceCacheEpoch } from './workspaceCacheLifecycle';
import { formatVoiceArtifactReference, type VoiceArtifactReference } from './voiceCallArtifactReferences';
import type { EarlyVoiceTurn } from './rustCore/voice/voiceTurnDelivery';
import type { VoicePreparationTiming } from './rustCore/voice/voiceTurnProtocol';

/** Rust core builds send the turn through the Worker core (voiceTurn unit). */
const VOICE_TURN_RUST_ENABLED: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === '1';

export interface VoiceCallTurn {
  callId: string;
  chatId: string;
  turnId: string;
  text: string;
  createdAt?: number;
  deferProjectContext?: boolean;
  embedReferences?: VoiceArtifactReference[];
  heardBoundary?: VoiceHeardBoundary;
  isCurrent?: () => boolean;
  /** Called once the optimistic user message is visible in chat history. */
  onVisible?: () => void;
  /** Early-end preparation of this turn by the Rust core (core builds only). */
  early?: Promise<EarlyVoiceTurn>;
}

/**
 * A page that runs several chats at once may put a finished sentence into another chat itself.
 * True: it did, and nothing of the sentence is written into the call's chat. False: the sentence is
 * a turn of the call. It must never send the same turn id twice: a turn that throws is tried again.
 */
export type VoiceTurnPlacer = (turn: Pick<VoiceCallTurn, 'callId' | 'chatId' | 'turnId' | 'text'>) => Promise<boolean>;
let placeTurn: VoiceTurnPlacer | null = null;

/** Without a placer (the current app never sets one) every sentence is a turn of the call. */
export function setVoiceTurnPlacer(placer: VoiceTurnPlacer | null): void {
  placeTurn = placer;
}

interface VoiceCallDeliveryFailure {
  errorClass?: string;
  errorCode?: string;
  httpStatus?: number;
  module?: string;
  line?: number;
}

const deliveryErrorClasses = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'DOMException', 'AbortError', 'OperationError', 'InvalidStateError', 'InvalidAccessError', 'DataError',
  'QuotaExceededError', 'ConstraintError', 'TransactionInactiveError', 'NotFoundError', 'DataCloneError',
  'NetworkError', 'PreflightRejectionError', 'PendingAdmissionCompatibilityError']);
// Match complete static guard messages only. Never emit arbitrary exception text.
const privacyFailureCodes = new Map([
  ['Personal privacy snapshot is invalid', 'privacy_snapshot_invalid'],
  ['Personal privacy decryption failed', 'privacy_decryption_failed'],
  ['Personal privacy entry is invalid', 'privacy_entry_invalid'],
  ['Personal privacy snapshot is missing encrypted row content', 'privacy_entry_missing'],
  ['Personal privacy freshness check failed', 'privacy_snapshot_rejected'],
  ['Personal privacy connection changed', 'privacy_connection_changed'],
  ['Personal privacy freshness check timed out', 'privacy_snapshot_timeout'],
  ['Personal privacy freshness request could not be sent', 'privacy_snapshot_unsent'],
  ['Personal privacy full snapshot owner changed', 'privacy_full_owner_changed'],
  ['Personal privacy session expired before send', 'privacy_session_expired'],
  ['Personal privacy full snapshot unavailable', 'privacy_full_unavailable'],
  ['Personal privacy full snapshot owner unavailable', 'privacy_full_owner_unavailable'],
  ['Personal privacy owner unavailable', 'privacy_owner_unavailable'],
  ['Personal privacy owner changed while saving preferences', 'privacy_owner_changed'],
  ['Personal privacy receipt does not match this turn', 'privacy_receipt_mismatch'],
  ['Personal privacy unchanged response has no matching prepared snapshot', 'privacy_cache_mismatch'],
  ['Personal privacy changes are not yet confirmed by the server; retry after saving them', 'privacy_policy_unconfirmed'],
  ['Personal privacy scope changed during freshness check', 'privacy_freshness_changed'],
  ['Personal privacy owner or preferences changed before filtering', 'privacy_filter_changed'],
]);
// Exact static predecessor guards only; never export raw exception messages.
const predecessorFailureCodes = new Map([
  ['Pending message row is unavailable for durable embed preparation.', 'pending_message_row_unavailable'],
  ['Pending message embed bundle is invalid.', 'pending_message_journal_invalid'],
  ['Reply recovery requires a connected foreground chat.', 'reply_recovery_foreground_required'],
  ['Completed reply discovery timed out.', 'reply_recovery_discovery_timeout'],
  ['Completed reply discovery did not finish.', 'reply_recovery_not_completed'],
]);
const deliveryErrorCodes = new Set(['immutable_chat_key_mismatch', 'message_identity_mismatch', 'preflight_mismatch',
  'recovery_key_mismatch', 'version_conflict', 'inference_commitment_mismatch', 'client_update_required',
  'durable_preflight_failed', 'preflight_expired', 'preflight_required', 'team_chat_scope_mismatch',
  'existing_chat_metadata_forbidden', 'websocket_receipt_connection_changed',
  // Fixed refusal codes of the Rust voiceTurn unit (core builds only).
  'voice_turn_chat_unknown', 'voice_turn_unknown', 'voice_turn_not_prepared', 'voice_turn_not_bound',
  'voice_turn_failed', 'voice_turn_protocol', 'not_admitted', 'core_busy', 'local_session', 'disconnected', 'scope_changed',
  ...privacyFailureCodes.values(), ...predecessorFailureCodes.values()]);
const deliveryHttpStatuses = new Set([400, 401, 403, 404, 408, 409, 413, 422, 429, 500, 502, 503, 504]);
const deliveryErrorModules = new Set(['services/voiceCallTurns.ts', 'services/chatSyncService.ts',
  'services/sendersChatMessages.ts', 'services/preparedPrivacyForSend.ts', 'services/preflightAcknowledgement.ts',
  'services/serverCapabilityGate.ts', 'services/outboundMessageSends.ts', 'services/personalChatTurnBarrier.ts',
  'services/fastAdmissionJournal.ts', 'services/fastAdmissionPhaseJournal.ts', 'services/savedPersonalAdmissionHistory.ts',
  'services/websocketService.ts', 'services/chatKeyWriteGuard.ts', 'services/chatKeyConsistency.ts',
  'services/encryption/ChatKeyManager.ts', 'services/db.ts', 'services/db/messageOperations.ts',
  'services/db/chatCrudOperations.ts', 'services/db/messageJournalOperations.ts', 'utils/chatCompletionRecovery.ts',
  // Core builds only: flag-off builds must not carry Rust core paths.
  ...(VOICE_TURN_RUST_ENABLED ? ['services/rustCore/voice/voiceTurnDelivery.ts', 'services/rustCore/voice/voiceTurnClient.ts'] : [])]);

/** Extract only known categories and a static repository location. The raw
 * message, stack, URL and query never enter delivery evidence. */
function deliveryFailureMetadata(error: unknown): VoiceCallDeliveryFailure {
  if (!error || typeof error !== 'object') return {};
  const value = error as { name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown;
    constructor?: { name?: unknown }; stack?: unknown };
  const failure: VoiceCallDeliveryFailure = {};
  for (const name of [value.constructor?.name, value.name]) {
    if (typeof name === 'string' && deliveryErrorClasses.has(name)) { failure.errorClass = name; break; }
  }
  if (typeof value.code === 'string' && deliveryErrorCodes.has(value.code)) failure.errorCode = value.code;
  if (!failure.errorCode && error instanceof Error) {
    const privacyCode = privacyFailureCodes.get(error.message) ?? predecessorFailureCodes.get(error.message);
    if (privacyCode) failure.errorCode = privacyCode;
  }
  const status = value.status ?? value.statusCode;
  if (typeof status === 'number' && deliveryHttpStatuses.has(status)) failure.httpStatus = status;
  if (typeof value.stack === 'string') {
    for (const frame of value.stack.slice(0, 16_384).split('\n').slice(1, 17)) {
      const location = frame.match(/\/src\/([A-Za-z0-9_/]+\.ts)(?:\?[^\s):]*)?:(\d{1,6}):\d{1,6}\)?\s*$/);
      if (!location || !deliveryErrorModules.has(location[1])) continue;
      const line = Number(location[2]);
      if (line < 1) continue;
      failure.module = location[1]; failure.line = line; break;
    }
  }
  return failure;
}

/** Local, content-free delivery evidence. Never contains text, audio or credentials. */
export function reportVoiceCallTurnDelivery(
  turn: Pick<VoiceCallTurn, 'callId' | 'chatId' | 'turnId'>,
  phase: string,
  reason?: string,
  failure?: VoiceCallDeliveryFailure,
  preparation?: VoicePreparationTiming,
): void {
  if (typeof window === 'undefined') return;
  // Reasons are fixed categories (never content), so issue reports can show
  // why a spoken turn never reached the server (NRUV9).
  if (phase === 'refused' || phase === 'failed') console.warn(`[VoiceCall] Turn delivery ${phase}:`, reason ?? 'unknown');
  window.dispatchEvent(new CustomEvent('voiceCallTurnDelivery', { detail: {
    callId: turn.callId, chatId: turn.chatId, turnId: turn.turnId, phase,
    ...(reason ? { reason } : {}), ...(failure ? { failure } : {}),
    ...(preparation ? { preparation } : {}),
  } }));
}

const canonicalPrerequisites = new Set([
  'sender', 'predecessor', 'predecessor_wait', 'journal_read', 'reply_discovery', 'optimistic_timestamp', 'model_admission', 'personal_privacy',
  'fast_admission', 'connected_accounts', 'embed_preparation', 'saved_history', 'metadata_and_keys',
  'private_context', 'history_projection', 'embed_storage', 'preflight_key', 'preflight_ciphertext',
  'preflight_journal', 'preflight_serialization', 'preflight_receipt', 'preflight_dispatch',
  'preflight_ack', 'canonical_dispatch',
] as const);
type CanonicalPrerequisite = typeof canonicalPrerequisites extends Set<infer Stage> ? Stage : never;

/** Fixed, content-free checkpoints survive bundled stacks without recording
 * error messages, chat content, key material or private context. */
export function createVoiceCallSendDiagnostics(message: Pick<Message,
  'chat_id' | 'message_id' | 'voice_mode' | 'voice_call_id' | 'voice_turn_id'>) {
  const ids = [message.chat_id, message.message_id, message.voice_call_id, message.voice_turn_id];
  const valid = message.voice_mode === true && message.voice_turn_id === message.message_id
    && ids.every(value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value));
  const turn = valid ? { callId: message.voice_call_id!, chatId: message.chat_id, turnId: message.voice_turn_id! } : null;
  let stage: CanonicalPrerequisite = 'sender';
  return {
    enter(next: CanonicalPrerequisite) {
      if (!turn || !canonicalPrerequisites.has(next)) return;
      stage = next;
      reportVoiceCallTurnDelivery(turn, 'canonical_prerequisite', stage);
    },
    failed() {
      if (turn) reportVoiceCallTurnDelivery(turn, 'canonical_prerequisite_failed', stage);
    },
  };
}

function deliveryFailureCode(error: unknown): string {
  if (error instanceof Error) {
    const privacyCode = privacyFailureCodes.get(error.message) ?? predecessorFailureCodes.get(error.message);
    if (privacyCode) return privacyCode;
    if (error.message === 'The previous encrypted reply has not been saved. Retry this message after recovery.') return 'predecessor_not_saved';
    if (error.message === 'An active message send cannot change its immutable content.') return 'message_identity_conflict';
    if (error.message === 'Cannot bind a settled encrypted chat turn.') return 'turn_already_settled';
  }
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && deliveryErrorCodes.has(code) ? code : 'operation_failed';
}

/** The ordinary sender owns encryption, admission, routing, retries and responses.
 * No assistant transcript or spoken projection is ever written by this adapter.
 */
/**
 * Core builds: loads the call's chat into the Worker core while the call
 * connects, so the core holds its key wrapper, messages_v and history when it
 * builds a turn. False when the core could not admit it (the call then ends
 * before any turn is sent). Flag-off builds keep the TypeScript send and admit nothing.
 */
export async function admitVoiceCallChat(chatId: string): Promise<boolean> {
  if (!VOICE_TURN_RUST_ENABLED) return true;
  const { admitChatInRustCoreDetailed } = await import('./rustCore/socketFrameForwarder');
  // Waits (bounded) for the Worker core bridge of a page that is still booting.
  return (await admitChatInRustCoreDetailed(chatId, null)).ok;
}

export async function sendVoiceCallTurn(turn: VoiceCallTurn): Promise<boolean> {
  let phase = 'validating';
  const enter = (next: string, timing?: VoicePreparationTiming) => {
    phase = next;
    reportVoiceCallTurnDelivery(turn, next, undefined, undefined, timing);
  };
  const refuse = (reason: string) => { reportVoiceCallTurnDelivery(turn, 'refused', reason); return false; };
  enter(phase);
  let earlyHandedOff = false;
  try {
    if (!turn.callId || !turn.chatId || !turn.turnId || !turn.text.trim()) return refuse('invalid_turn');
    const identity = getWorkspaceCacheIdentity();
    const epoch = getWorkspaceCacheEpoch();
    const current = () => !!identity && identity === getWorkspaceCacheIdentity() && epoch === getWorkspaceCacheEpoch() && (turn.isCurrent?.() ?? true);
    if (!current()) return refuse('scope_changed');
    // A sentence about pictures of the call's camera stays with them.
    if (placeTurn && !turn.embedReferences?.length) {
      enter('placing');
      const { callId, chatId, turnId, text } = turn;
      if (await placeTurn({ callId, chatId, turnId, text: text.trim() })) {
        turn.onVisible?.();
        enter('placed');
        return true;
      }
      if (!current()) return refuse('scope_changed');
    }
    enter('sender_loading');
    const { chatSyncService } = await import('./chatSyncService');
    if (!current()) return refuse('scope_changed');
    if (!chatSyncService.webSocketConnected_FOR_SENDERS_ONLY) return refuse('disconnected');
    const references = [...new Map((turn.embedReferences ?? []).map(ref => [ref.embed_id, ref])).values()];
    const message: Message = {
      message_id: turn.turnId, chat_id: turn.chatId, role: 'user',
      content: [turn.text.trim(), ...references.map(formatVoiceArtifactReference)].join('\n\n'),
      created_at: turn.createdAt ?? Math.floor(Date.now() / 1000), status: 'sending',
      voice_call_id: turn.callId, voice_turn_id: turn.turnId, voice_mode: true,
      ...(turn.heardBoundary ? { voice_heard_boundary: turn.heardBoundary } : {}),
      auto_speak: true, preserve_draft: true,
    };
    enter('chat_loading');
    const chat = await chatDB.getChat(turn.chatId);
    if (!current()) return refuse('scope_changed');
    if (!chat || chat.team_id || chat.chat_visibility === 'direct') return refuse('personal_chat_unavailable');
    const persistOptimisticTurn = async (): Promise<boolean> => {
      // Match the ordinary composer's encrypted optimistic row before admission.
      // Delivery metadata belongs only to this request, never the durable row.
      const { voice_call_id: _call, voice_turn_id: _turn, voice_mode: _voice,
        auto_speak: _speak, preserve_draft: _draft, voice_heard_boundary: _heard, ...durableMessage } = message;
      enter('message_saving');
      await chatDB.saveMessage(durableMessage);
      if (!current()) return refuse('scope_changed');
      enter('chat_refreshing');
      const currentChat = await chatDB.getChat(turn.chatId);
      if (!current()) return refuse('scope_changed');
      if (!currentChat) return refuse('personal_chat_unavailable');
      const optimisticChat = { ...currentChat, messages_v: (currentChat.messages_v ?? 0) + 1,
        updated_at: message.created_at, last_edited_overall_timestamp: message.created_at };
      enter('chat_updating');
      await chatDB.updateChat(optimisticChat);
      if (!current()) return refuse('scope_changed');
      chatSyncService.dispatchEvent(new CustomEvent('chatUpdated', {
        detail: { chat_id: turn.chatId, chat: optimisticChat, newMessage: durableMessage },
      }));
      turn.onVisible?.();
      // The chat the user is now talking in is the chat they left off in (3X228).
      // loadChat records last_opened only when it finishes, and it returns early
      // while call turns are in flight. Recording it at the first turn, not at
      // bind, keeps an empty call chat (removed after hangup) out of the resume card.
      const { userProfile } = await import('../stores/userProfile');
      if (get(userProfile).last_opened !== turn.chatId) {
        void chatSyncService.sendSetActiveChat(turn.chatId).catch((error: unknown) => {
          console.error('[voiceCallTurns] Could not record the call chat as last opened:', turn.chatId, error);
        });
      }
      return true;
    };
    if (VOICE_TURN_RUST_ENABLED) {
      const { deliverVoiceTurnThroughCore } = await import('./rustCore/voice/voiceTurnDelivery');
      if (!current()) return refuse('scope_changed');
      // Snapshot preparation is text-independent. It may overlap local writes,
      // but the core's commit and the main socket send must wait for those writes.
      let persistencePending = true;
      const persistence = persistOptimisticTurn().finally(() => { persistencePending = false; });
      earlyHandedOff = true;
      const accepted = await deliverVoiceTurnThroughCore({
        callId: turn.callId, chatId: turn.chatId, turnId: turn.turnId, content: message.content ?? '', createdAt: message.created_at,
        heardBoundary: turn.heardBoundary,
        deferProjectContext: turn.deferProjectContext,
        enter: (next, timing) => persistencePending
          ? reportVoiceCallTurnDelivery(turn, next, undefined, undefined, timing) : enter(next, timing),
        isCurrent: current,
      }, turn.early, persistence);
      if (!accepted) return false;
      enter('accepted');
      return true;
    }
    if (!await persistOptimisticTurn()) return false;
    enter('canonical_sending');
    await chatSyncService.sendNewMessage(message);
    enter('receipt_reading');
    const stored = await chatDB.getMessage(turn.turnId);
    if (!stored) return refuse('message_row_unavailable');
    if (stored.status === 'failed') return refuse('message_failed');
    if (stored.status === 'waiting_for_internet') return refuse('message_waiting_for_connection');
    enter('accepted');
    return true;
  } catch (error) {
    reportVoiceCallTurnDelivery(turn, 'failed', `${phase}:${deliveryFailureCode(error)}`, deliveryFailureMetadata(error));
    throw error;
  } finally {
    // A refused turn never reaches the core send; drop its early preparation.
    if (VOICE_TURN_RUST_ENABLED && turn.early && !earlyHandedOff) {
      void import('./rustCore/voice/voiceTurnDelivery').then((delivery) => delivery.discardEarlyVoiceTurn(turn.early));
    }
  }
}

/**
 * A spoken turn that could not be delivered after every retry stays in the
 * call's chat as a failed, retryable message instead of "Sending…" (TASK-5052).
 * Only a row still waiting for delivery changes; an accepted row is never touched.
 */
export async function markVoiceTurnUndelivered(chatId: string, turnId: string): Promise<void> {
  const stored = await chatDB.getMessage(turnId);
  if (!stored || stored.chat_id !== chatId || stored.status !== 'sending') return;
  await chatDB.updateMessageStatus(turnId, 'failed');
  const { chatSyncService } = await import('./chatSyncService');
  chatSyncService.dispatchEvent(new CustomEvent('messageStatusChanged', {
    detail: { chatId, messageId: turnId, status: 'failed' },
  }));
}
