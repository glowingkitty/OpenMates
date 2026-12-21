import { withoutDesignReference } from "./designSourceForTurn";
import { clearApplicationPreviewSessions, handleApplicationPreviewStatusUpdate } from "./applicationPreviewService";
import { OutboundMessageSends } from "./outboundMessageSends";
// frontend/packages/ui/src/services/chatSyncService.ts
// Handles chat data synchronization between client and server via WebSockets.
// figma-visual-proof: not-required. The focus offer only adds transport fields.
import { chatDB } from "./db";
import { clearPersonalChatTurnBarriers, failPersonalChatMessage, failPersonalChatTurn, markPersonalChatReplyEnded, markPersonalChatReplyRunning, reservePersonalChatTurn } from "./personalChatTurnBarrier";
import { getApiEndpoint } from '../config/api';
import { getWorkspaceCacheIdentity } from './workspaceQueryCache';
import { offerOpenedChatStartup, suspendOpenedChatStartup } from "./rustCore/startupOpenedChats";
import { chatKeyManager } from "./encryption/ChatKeyManager";
import { getCachedChatVersionMap } from "./db/chatKeyManagement";
import { isWebSocketConnectionChanged, webSocketService } from "./websocketService";
import { websocketStatus } from "../stores/websocketStatusStore";
import { notificationStore } from "../stores/notificationStore";
import { aiTypingStore } from "../stores/aiTypingStore";
import { phasedSyncState } from "../stores/phasedSyncStateStore";
import {
  handlePhasedSyncRetryableErrorImpl,
  type PhasedSyncRetryablePayload,
} from "./chatSyncPhasedRetry";
import { chatSyncActivity } from "../stores/chatSyncActivityStore";
import { activeChatFocusStore } from "../stores/activeChatFocusStore";
import { activeChatStore } from "../stores/activeChatStore";
import { phaseFromProjectFileResult } from "./projectFileProgress";
import {
  activeTeamId,
  activeTeamContext,
  TEAM_CONTEXT_CHANGED_EVENT,
  type TeamContextSnapshot,
} from "../stores/teamStore";
import { get } from "svelte/store";
import { forcedLogoutInProgress, isLoggingOut } from "../stores/signupState";
import { authStore } from "../stores/authStore";
import type {
  OfflineChange,
  Chat,
  Message,
  PIIMapping,
  AITaskInitiatedPayload,
  AIMessageUpdatePayload,
  AIBackgroundResponseCompletedPayload,
  AITypingStartedPayload,
  AIMessageReadyPayload,
  AITaskCancelRequestedPayload,
  ChatTitleUpdatedPayload,
  ChatDraftUpdatedPayload,
  ChatMessageReceivedPayload,
  ChatMessageConfirmedPayload,
  ChatDeletedPayload,
  MessageDeletedPayload,
  InitialSyncResponsePayload,
  Phase1LastChatPayload,
  CachePrimedPayload,
  CacheStatusResponsePayload,
  ChatContentBatchResponsePayload,
  OfflineSyncCompletePayload,
  // New phased sync types
  PhasedSyncRequestPayload,
  PhasedSyncCompletePayload,
  SyncStatusResponsePayload,
  Phase1bChatContentPayload,
  Phase2RecentChatsPayload,
  Phase3FullSyncPayload,
  BackgroundMessageSyncPayload,
  LoadMoreChatsResponsePayload,
  MetadataChatsResponsePayload,
  // Client to Server specific payloads (if not already covered or if preferred to list them all here)
  // UpdateTitlePayload, // Now in types/chat.ts
  // UpdateDraftPayload, // Now in types/chat.ts
  // SyncOfflineChangesPayload, // Now in types/chat.ts
  RequestChatContentBatchPayload, // Now in types/chat.ts
  // DeleteChatPayload, // Now in types/chat.ts
  // DeleteDraftPayload, // Now in types/chat.ts
  // SendChatMessagePayload, // Now in types/chat.ts
  RequestCacheStatusPayload, // Now in types/chat.ts
  // SetActiveChatPayload, // Now in types/chat.ts
  // CancelAITaskPayload // Now in types/chat.ts
  SendEmbedDataPayload,
  StoreEmbedPayload,
  TeamChatMessageCreatedPayload,
  TeamAIProcessingPayload,
  TeamAIResponseCompletedPayload,
} from "../types/chat";
import * as aiHandlers from "./chatSyncServiceHandlersAI";
import * as chatUpdateHandlers from "./chatSyncServiceHandlersChatUpdates";
import * as coreSyncHandlers from "./chatSyncServiceHandlersCoreSync";
import * as phasedSyncHandlers from "./chatSyncServiceHandlersPhasedSync";
import {
  handleRecoveryJobsAvailableImpl, handleRecoveryOutputsAvailableImpl, handleMetadataJobsAvailableImpl,
  prepareRecoveryLifecycleImpl, resetRecoveryLifecycleImpl,
} from "./chatSyncServiceHandlersRecovery";
import * as senders from "./chatSyncServiceSenders";
import { flushPendingEmbedOperations } from "./embedSenders";
import { sendOfflineChangesImpl } from "./chatSyncServiceSenders";
import type {
  ConnectedAccountSendContext,
  PreparedConnectedAccountSendContext,
} from "./connectedAccountTokenBrokerService";
import type { ProjectFocusSendIntent } from "./projectFocusSendPreflight";
import { prepareConnectedAccountSendContext } from "./connectedAccountTokenBrokerService";
import { buildConnectedAccountSendContext, getConnectedAccountMutationEpoch, listConnectedAccounts } from "./connectedAccountStorageService";
import { ServerCapabilityGate } from "./serverCapabilityGate";
import { chatListCache } from "./chatListCache";
import { ActiveAITaskMap, runningChatIds, activityChats, subChatActivityIds } from "../stores/chatActivityStore";
import { chatMetadataCache } from "./chatMetadataCache";
import { getTeam } from "./teamService";
import {
  setProjectFileJobsCapabilityEnabled,
  setChatMetadataRecoveryCapabilityEnabled,
  setRemoteCommandJobsCapabilityEnabled,
} from "../config/api";

// All payload interface definitions are now expected to be in types/chat.ts

/** Rust core build: the sync unit decides the reconnect stale-draft probe. */
const RUST_SYNC_BUILD: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === "1";

const CHAT_CONTENT_BATCH_WS_READY_TIMEOUT_MS = 8_000;

type EarlyEmptyConnectedAccounts = { scope: string; mutationEpoch: number; empty: boolean } | null;
const EARLY_EMPTY_ACCOUNT_MAX_AGE_MS = 30_000;
let recentEmptyConnectedAccounts: { result: Exclude<EarlyEmptyConnectedAccounts, null>; checkedAt: number } | null = null;
let pendingEmptyConnectedAccounts: { scope: string; mutationEpoch: number; promise: Promise<EarlyEmptyConnectedAccounts> } | null = null;

type QueuedSnapshotSendScope = {
  chatId: string;
  workspace: string;
  teamId: string | null;
  teamEpoch: number;
  socketEpoch: number;
};

type PendingQueuedSnapshotSend = {
  scope: QueuedSnapshotSendScope;
  active: Set<object>;
  uncertain: boolean;
  allUserFramesDispatched: boolean;
};

export function canReuseEarlyEmptyConnectedAccounts(
  early: EarlyEmptyConnectedAccounts,
  current: { scope: string | null; mutationEpoch: number; authenticated: boolean; teamId: string | null },
): boolean {
  return !!early?.empty && !!current.scope && early.scope === current.scope
    && early.mutationEpoch === current.mutationEpoch && current.authenticated && !current.teamId;
}

/** Opt-in, bounded local timing only; never records message, account or chat identifiers. */
export function recordSendPreparationPhase(phase: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (window.sessionStorage.getItem('openmates:send-prep-timing') !== '1') return;
  } catch { return; }
  const target = window as Window & { __openmatesSendPrepPhases?: Array<{ phase: string; ms: number }> };
  const phases = target.__openmatesSendPrepPhases ?? [];
  phases.push({ phase, ms: performance.now() });
  if (phases.length > 80) phases.splice(0, phases.length - 80);
  target.__openmatesSendPrepPhases = phases;
}
const PROJECT_FILE_COMMIT_TIMEOUT_MS = 30_000;
const PROJECT_FILE_EXECUTOR_EVENTS = new Set([
  "project_file_operation_claim",
  "project_file_operation_result",
  "project_file_operation_reject",
]);
const REMOTE_COMMAND_ORIGIN_EVENTS = new Set([
  "remote_command_prepare",
  "remote_command_reject",
  "remote_command_stop",
  "remote_command_origin_completion",
]);

export interface BrowserProjectFileExecutor {
  available(payload: unknown): Promise<void>;
  request(payload: unknown): Promise<void>;
  stop(): void;
}

export interface BrowserRemoteCommandClient {
  review(payload: unknown): Promise<void>;
  event(payload: unknown): Promise<void>;
  response(kind: string, payload: unknown): void;
  owns(payload: unknown): boolean;
  stop(): void;
}

interface PendingProjectFileCommit {
  resolve: (payload: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}

export interface IndependentReplyView {
  chatId: string;
  taskId: string;
  userMessageId: string;
}

export class ChatSynchronizationService extends EventTarget {
  private readonly serverCapabilityGate = new ServerCapabilityGate();
  private lastWorkflowWarmup: { scope: string; at: number } | null = null;
  private lastChatMetadataPrefetch: { scope: string; at: number } | null = null;
  private lastQueuedSnapshotChat: string | null = null;
  private socketEpoch = 0;
  private completedPersonalPhasedSocket: { workspace: string; epoch: number } | null = null;
  private pendingQueuedSnapshotSends = new Map<string, PendingQueuedSnapshotSend>();
  private readonly outboundMessageSends = new OutboundMessageSends();
  private isSyncing = false;
  private serverChatOrder: string[] = [];
  private webSocketConnected = false;
  private cachePrimed = false;
  private initialSyncAttempted = false;
  // Tracks whether a full phased sync has ever completed this session.
  // Reset on logout/forced-logout, but kept across transient disconnects so
  // recovery-specific behavior can distinguish first-load from reconnect sync.
  private hasCompletedInitialSync = false;
  private cacheStatusRequestTimeout: NodeJS.Timeout | null = null;
  private readonly CACHE_STATUS_REQUEST_DELAY = 0; // INSTANT - cache is pre-warmed during /lookup
  public activeAITasks: Map<string, { taskId: string; userMessageId: string }> =
    new ActiveAITaskMap();
  // View state only. Encrypted send, claim and result recovery keep their own identities.
  private readonly independentReplyViews = new Map<string, IndependentReplyView>();
  private readonly closedIndependentReplyTasks = new Set<string>();
  public activeSubChatIds: Set<string> = new Set();
  private activityRevision = 0;
  private activityAncestry = new Map<string, { parent_id?: string | null }>();
  private activitySnapshotPending = false;
  private activitySnapshotQueued = false;
  private activityRequestedIds = new Set<string>();
  private activityFirstObserved = new Map<string, number>();
  private reloadActivityChats: (() => Promise<void>) | undefined;

  public warmChatMetadata(chatId?: string): void {
    if (!get(authStore).isAuthenticated || get(isLoggingOut) || get(forcedLogoutInProgress)
        || !webSocketService.isConnected()) return;
    const teamId = get(activeTeamId);
    const workspace = getWorkspaceCacheIdentity();
    const scope = `${workspace}:${teamId ?? 'personal'}`;
    const now = Date.now();
    const prefetchScope = `${scope}:${chatId ?? 'new'}`;
    if (this.lastChatMetadataPrefetch?.scope !== prefetchScope
        || now - this.lastChatMetadataPrefetch.at >= 30_000) {
      this.lastChatMetadataPrefetch = { scope: prefetchScope, at: now };
      void import('./chatMetadataWarmup')
        .then(({ prefetchChatMetadata }) => prefetchChatMetadata({ scope: workspace, teamId, chatId }))
        .catch(() => { /* The regular Send path retains its authoritative fallback. */ });
    }
    if (this.lastWorkflowWarmup?.scope === scope && now - this.lastWorkflowWarmup.at < 30_000) return;
    this.lastWorkflowWarmup = { scope, at: now };
    void webSocketService.sendMessage('chat_metadata_warmup', teamId ? { team_id: teamId } : {})
      .catch(() => { if (this.lastWorkflowWarmup?.scope === scope) this.lastWorkflowWarmup = null; });
  }

  public warmWorkflowMetadata(): void {
    this.warmChatMetadata();
  }

  public requestQueuedMessages(chatId: string, expectedScope?: QueuedSnapshotSendScope): void {
    if (!chatId || !get(authStore).isAuthenticated || !webSocketService.isConnected()
        || (expectedScope && !this.sameQueuedSnapshotScope(expectedScope, this.queuedSnapshotScope(chatId)))) return;
    void (async () => {
      const { incognitoChatService } = await import("./incognitoChatService");
      if (await incognitoChatService.getChat(chatId)) return; // Volatile turns have no cross-device snapshot.
      const chat = await chatDB.getChat(chatId);
      if (!chat || !webSocketService.isConnected()
          || (expectedScope && !this.sameQueuedSnapshotScope(expectedScope, this.queuedSnapshotScope(chatId)))) return;
      await webSocketService.sendMessage("get_queued_messages", {
        chat_id: chatId, ...(chat.team_id ? { team_id: chat.team_id } : {}),
      });
    })().catch(() => undefined);
  }

  private queuedSnapshotScope(chatId: string): QueuedSnapshotSendScope | null {
    const workspace = getWorkspaceCacheIdentity();
    if (!chatId || !workspace || !get(authStore).isAuthenticated
        || get(isLoggingOut) || get(forcedLogoutInProgress)
        || !this.webSocketConnected || !webSocketService.isConnected()) return null;
    const team = get(activeTeamContext);
    return { chatId, workspace, teamId: team.teamId,
      teamEpoch: team.epoch, socketEpoch: this.socketEpoch };
  }

  private sameQueuedSnapshotScope(a: QueuedSnapshotSendScope, b: QueuedSnapshotSendScope | null): boolean {
    return !!b && a.chatId === b.chatId && a.workspace === b.workspace
      && a.teamId === b.teamId && a.teamEpoch === b.teamEpoch
      && a.socketEpoch === b.socketEpoch;
  }

  private beginQueuedSnapshotSend(chatId: string): { entry: PendingQueuedSnapshotSend; token: object } | null {
    const scope = this.queuedSnapshotScope(chatId);
    if (!scope) return null;
    let entry = this.pendingQueuedSnapshotSends.get(chatId);
    if (!entry || !this.sameQueuedSnapshotScope(entry.scope, scope)) {
      entry = { scope, active: new Set(), uncertain: false, allUserFramesDispatched: true };
      this.pendingQueuedSnapshotSends.set(chatId, entry);
    }
    const token = {};
    entry.active.add(token);
    return { entry, token };
  }

  /** A queued snapshot may be uncertain while this same-socket user send is preflighting. */
  public deferUncertainQueuedSnapshotForActiveSend(chatId: string): boolean {
    const entry = this.pendingQueuedSnapshotSends.get(chatId);
    if (!entry || !entry.active.size
        || !this.sameQueuedSnapshotScope(entry.scope, this.queuedSnapshotScope(chatId))) return false;
    entry.uncertain = true;
    return true;
  }

  private finishQueuedSnapshotSend(
    pending: { entry: PendingQueuedSnapshotSend; token: object } | null,
    userFrameDispatched: boolean,
  ): void {
    if (!pending) return;
    const { entry, token } = pending;
    entry.active.delete(token);
    entry.allUserFramesDispatched &&= userFrameDispatched;
    if (entry.active.size || this.pendingQueuedSnapshotSends.get(entry.scope.chatId) !== entry) return;
    this.pendingQueuedSnapshotSends.delete(entry.scope.chatId);
    if (!entry.uncertain || !this.sameQueuedSnapshotScope(
      entry.scope, this.queuedSnapshotScope(entry.scope.chatId))) return;
    // The sender's success signal fires only after ws.send has queued the user
    // frame. On a caught transport failure or early return, keep the original
    // full-history reconciliation rather than pretending a send succeeded.
    if (entry.allUserFramesDispatched) this.requestQueuedMessages(entry.scope.chatId, entry.scope);
    else void this.requestChatContentBatch([entry.scope.chatId]);
  }

  /** Submit a CAS revision of an already queued user message. The server ACK is authoritative. */
  public async reviseQueuedMessage(params: {
    chatId: string;
    messageId: string;
    expectedRevision: number;
    content?: string;
    piiMappings?: PIIMapping[];
    queueMode?: "follow_up" | "steer";
  }): Promise<void> {
    if (!get(authStore).isAuthenticated || !webSocketService.isConnected()) {
      throw new Error("Queued message editing requires a connected authenticated session");
    }
    if (!params.chatId || !params.messageId || !Number.isSafeInteger(params.expectedRevision) ||
        params.expectedRevision < 1 || (params.content === undefined && !params.queueMode)) {
      throw new Error("Invalid queued message revision");
    }
    const { incognitoChatService } = await import("./incognitoChatService");
    const isIncognito = Boolean((await incognitoChatService.getChat(params.chatId))?.is_incognito);
    const row = isIncognito
      ? (await incognitoChatService.getMessagesForChat(params.chatId))
          .find((message) => message.message_id === params.messageId)
      : await chatDB.getMessage(params.messageId);
    if (!row || row.chat_id !== params.chatId || row.role !== "user" ||
        row.queue_revision !== params.expectedRevision || row.status !== "queued") {
      throw new Error("Queued message changed; refresh before editing");
    }
    const clientRequestId = crypto.randomUUID();
    const payload: Record<string, unknown> = {
      chat_id: params.chatId, message_id: params.messageId,
      expected_revision: params.expectedRevision, client_request_id: clientRequestId,
      ...(params.queueMode ? { queue_mode: params.queueMode } : {}),
    };
    const chat = await chatDB.getChat(params.chatId);
    if (chat?.team_id) payload.team_id = chat.team_id;
    if (params.content !== undefined) {
      if (!params.content.trim()) throw new Error("Queued message cannot be empty");
      payload.content = params.content;
      if (!isIncognito) {
        const chatKey = await chatKeyManager.getKey(params.chatId);
        const { ensureChatKeySafeForWrite } = await import("./chatKeyWriteGuard");
        const { encryptWithChatKey } = await import("./encryption/MessageEncryptor");
        if (!chatKey || !(await ensureChatKeySafeForWrite(params.chatId, chatKey, "queued message revision"))) {
          throw new Error("Chat key unavailable for queued message revision");
        }
        payload.encrypted_content = await encryptWithChatKey(params.content, chatKey);
        payload.encrypted_pii_mappings = params.piiMappings?.length
          ? await encryptWithChatKey(JSON.stringify(params.piiMappings), chatKey)
          : null;
      }
    }
    await new Promise<void>((resolve, reject) => {
      const matches = (detail: Record<string, unknown>) =>
        detail.chat_id === params.chatId && detail.message_id === params.messageId;
      const cleanup = () => {
        clearTimeout(timeout);
        this.removeEventListener("queuedMessageUpdated", updated);
        this.removeEventListener("queuedMessageRevisionRejected", rejected);
      };
      const updated = (event: Event) => {
        const detail = (event as CustomEvent<Record<string, unknown>>).detail;
        if (!matches(detail) || detail.client_request_id !== clientRequestId ||
            detail.queue_revision !== params.expectedRevision + 1) return;
        cleanup(); resolve();
      };
      const rejected = (event: Event) => {
        const detail = (event as CustomEvent<Record<string, unknown>>).detail;
        if (!matches(detail) || detail.client_request_id !== clientRequestId) return;
        cleanup(); reject(new Error(String(detail.reason_code ?? "Queued message revision rejected")));
      };
      const timeout = setTimeout(() => { cleanup(); reject(new Error("Queued message revision timed out")); }, 20_000);
      this.addEventListener("queuedMessageUpdated", updated);
      this.addEventListener("queuedMessageRevisionRejected", rejected);
      void webSocketService.sendMessage("revise_queued_message", payload)
        .catch((error) => { cleanup(); reject(error); });
    });
    if (isIncognito && params.content !== undefined) {
      await incognitoChatService.updateMessage(params.chatId, params.messageId, (current) => {
        if (current.queue_revision !== params.expectedRevision + 1 &&
            current.queue_dispatch_status !== "processing") return null;
        return { ...current, content: params.content,
          pii_mappings: params.piiMappings?.length ? params.piiMappings : undefined };
      });
      this.dispatchEvent(new CustomEvent("queuedMessageUpdated", {
        detail: { chat_id: params.chatId, message_id: params.messageId,
          queue_revision: params.expectedRevision + 1 },
      }));
    }
  }

  public async hydrateSidebarChats(
    ids: string[],
    options?: { allowMissing?: boolean; isCurrent?: () => boolean },
  ): Promise<ReadonlySet<string>> {
    const saved = new Set<string>();
    if (!ids.length || !get(authStore).isAuthenticated) return saved;
    const identity = getWorkspaceCacheIdentity(), teamId = get(activeTeamId);
    const isCurrent = () => identity === getWorkspaceCacheIdentity() && (options?.isCurrent?.() ?? true);
    for (let start = 0; start < ids.length; start += 100) {
      if (!isCurrent()) return saved;
      const requestedIds = ids.slice(start, start + 100);
      const response = await fetch(getApiEndpoint(`/v1/chats/metadata/batch${teamId ? `?team_id=${encodeURIComponent(teamId)}` : ''}`), {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_ids: requestedIds }),
      });
      if (!isCurrent()) return saved;
      if (options?.allowMissing && requestedIds.length === 1 && response.status === 404) return saved;
      if (!response.ok) throw new Error('Sidebar chat metadata unavailable');
      const data = await response.json() as { chats: Array<Omit<Partial<Chat>, 'created_at' | 'updated_at'> & { id: string; created_at?: number | string; updated_at?: number | string }> };
      for (const record of data.chats) {
        if (!isCurrent()) return saved;
        if (!requestedIds.includes(record.id) ||
          (record.team_id !== undefined && (record.team_id ?? null) !== teamId)) continue;
        // This is server header classification only. Do not copy the remote
        // counter into a local row with no retained transcript.
        if (Number(record.messages_v ?? 0) > 0) saved.add(record.id);
        if (await chatDB.getChat(record.id)) continue;
        const seconds = (value: number | string | undefined): number | undefined => {
          if (value == null || value === '') return undefined;
          const numeric = Number(value);
          const parsed = Number.isFinite(numeric) ? numeric : Date.parse(String(value)) / 1000;
          return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
        };
        const timestamp = seconds(record.last_edited_overall_timestamp) ?? seconds(record.updated_at) ?? seconds(record.created_at) ?? 0;
        const chat: Chat = { ...record, chat_id: record.id, team_id: teamId,
          encrypted_title: record.encrypted_title ?? null, messages_v: 0, title_v: record.title_v ?? 0,
          unread_count: 0, created_at: seconds(record.created_at) ?? timestamp, updated_at: timestamp, last_edited_overall_timestamp: timestamp };
        if (!isCurrent()) return saved;
        await chatDB.addChat(chat, undefined, { isFromSync: true, writeGuard: () => {
          if (!isCurrent()) throw new Error('Sidebar workspace changed');
        } });
        if (!isCurrent()) return saved;
        const classified = await chatDB.getChat(chat.chat_id);
        if (!isCurrent()) return saved;
        if (classified) this.dispatchEvent(new CustomEvent('chatUpdated', { detail: { chat_id: classified.chat_id, chat: classified } }));
      }
    }
    return saved;
  }

  public async refreshChatActivity(): Promise<void> {
    if (!get(authStore).isAuthenticated || get(isLoggingOut) || get(forcedLogoutInProgress)) return;
    if (this.activitySnapshotPending) { this.activitySnapshotQueued = true; return; }
    const identity = getWorkspaceCacheIdentity();
    const revision = this.activityRevision;
    const teamId = get(activeTeamId);
    this.activitySnapshotPending = true;
    try {
      const response = await fetch(getApiEndpoint(`/v1/chats/activity${teamId ? `?team_id=${encodeURIComponent(teamId)}` : ''}`), { credentials: 'include' });
      if (identity !== getWorkspaceCacheIdentity()) return;
      if (response.status === 401) {
        // A rejected snapshot must trigger the existing authoritative session
        // check, or every focus/reconnect keeps querying with the expired cookie.
        this.activitySnapshotQueued = false;
        const { checkAuth } = await import('../stores/authStore');
        if (identity === getWorkspaceCacheIdentity()) await checkAuth(undefined, true);
        return;
      }
      if (!response.ok) throw new Error('Activity snapshot unavailable');
      const snapshot = await response.json() as { active_tasks: Array<{ chat_id: string; task_id: string }>; chats: Array<{ chat_id: string; parent_id?: string | null }> };
      if (identity !== getWorkspaceCacheIdentity() || revision !== this.activityRevision) return;
      this.activityAncestry = new Map(snapshot.chats.map(chat => [chat.chat_id, chat]));
      const active = new Map(snapshot.active_tasks.map(task => [task.chat_id, task.task_id]));
      // Newly started chats can reach the socket before their database row.
      for (const [id, task] of this.activeAITasks) if (!active.has(id) && Date.now() - (this.activityFirstObserved.get(id) ?? 0) < 3000) active.set(id, task.taskId);
      for (const id of get(runningChatIds)) if (!active.has(id)) {
        aiTypingStore.clearTypingForChat(id);
        this.activeSubChatIds.delete(id);
      }
      subChatActivityIds.set(new Set(this.activeSubChatIds));
      const endedTasks: Array<{ chatId: string; taskId: string; userMessageId?: string }> = [];
      for (const [id, task] of this.activeAITasks) if (active.get(id) !== task.taskId) {
        this.activeAITasks.delete(id); aiTypingStore.clearTypingForChat(id);
        endedTasks.push({ chatId: id, taskId: task.taskId, userMessageId: task.userMessageId || undefined });
      }
      for (const [id, taskId] of active) if (!this.activeAITasks.has(id)) this.activeAITasks.set(id, { taskId, userMessageId: '' });
      for (const task of endedTasks) {
        // The activity endpoint is authoritative after a tab resumes. A background
        // completion may have no WebSocket terminal frame for this device.
        // Install any replacement first so terminal listeners still see it running.
        this.dispatchEvent(new CustomEvent('aiTaskEnded', { detail: {
          ...task, status: 'completed',
        } }));
      }
      this.activityRequestedIds.clear();
      await this.reloadActivityChats?.();
    } catch (error) { console.warn('[ChatSyncService] Activity snapshot failed:', error); }
    finally {
      this.activitySnapshotPending = false;
      if (this.activitySnapshotQueued) {
        this.activitySnapshotQueued = false;
        void this.refreshChatActivity();
      }
    }
  }
  private syncingMessageIds: Set<string> = new Set(); // Track message IDs being sent to server to prevent duplicates

  // CRITICAL: Sync timeout mechanism to prevent UI from being stuck in "Loading chats..." state
  // This handles cases where the server never sends phased_sync_complete or events are missed
  private phasedSyncTimeout: NodeJS.Timeout | null = null;
  private phasedSyncStartGeneration = 0;
  private readonly PHASED_SYNC_TIMEOUT_MS = 30000; // 30 seconds timeout for phased sync
  private syncCompletedViaTimeout = false; // Track if completion was via timeout (for debugging)

  // CACHE STATUS RETRY: When server responds with primed=false, the backend triggers
  // cache re-warming. We poll periodically until primed=true or max retries reached.
  // This handles reconnection after long disconnects where the primed_flag TTL expired.
  private cacheStatusRetryTimer: NodeJS.Timeout | null = null;
  private cacheStatusRetryCount = 0;
  private cacheStatusServerChatCount = 0;
  private hasCurrentConnectionCacheStatusCount = false;
  private readonly CACHE_STATUS_RETRY_INTERVAL_MS = 3000; // Poll every 3 seconds
  private readonly CACHE_STATUS_MAX_RETRIES = 10; // Give up after 30 seconds (10 * 3s)

  // DATA INCONSISTENCY RE-SYNC: Batches chat IDs from chatDataInconsistency events
  // and triggers a single requestChatContentBatch after a short debounce.
  // This ensures immediate re-sync instead of waiting for the next full sync cycle.
  private inconsistentChatIds: Set<string> = new Set();
  private inconsistencyDebounceTimer: NodeJS.Timeout | null = null;
  private readonly INCONSISTENCY_DEBOUNCE_MS = 500; // Batch inconsistencies detected within 500ms
  private projectFileExecutor: BrowserProjectFileExecutor | null = null;
  private remoteCommandClient: BrowserRemoteCommandClient | null = null;
  private pendingProjectFileCommits = new Map<
    string,
    PendingProjectFileCommit
  >();

  /**
   * Converge a server-confirmed focus activation into the encrypted chat metadata
   * and live UI stores. Project focus activation calls this directly after REST;
   * catalog focus activation reaches it through the existing WebSocket event.
   */
  public async applyConfirmedFocusActivation(
    chatId: string,
    focusId: string,
    projectName?: string,
  ): Promise<void> {
    let stage = "load_chat";
    activeChatFocusStore.setActiveFocus(chatId, focusId);
    try {
      const chat = await chatDB.getChat(chatId);
      if (!chat) throw new Error("Focus activation chat is unavailable");
      stage = "load_key";
      const chatKey = await chatKeyManager.getKey(chatId);
      if (!chatKey) throw new Error("Focus activation chat key is unavailable");
      stage = "verify_key";
      const { ensureChatKeySafeForWrite } = await import("./chatKeyWriteGuard");
      if (!(await ensureChatKeySafeForWrite(chatId, chatKey, "active focus id encryption"))) {
        throw new Error("Focus activation chat key is unsafe for write");
      }
      stage = "encrypt_metadata";
      const { encryptWithChatKey, decryptWithChatKey } = await import("./encryption/MessageEncryptor");
      const encryptedFocusId = await encryptWithChatKey(focusId, chatKey);
      chat.encrypted_active_focus_id = encryptedFocusId;
      // Reset only the accepted mode; retain the independent Project base run.
      if (chat.encrypted_focus_phase_state) {
        const text = await decryptWithChatKey(chat.encrypted_focus_phase_state, chatKey);
        const states = text ? JSON.parse(text) : {};
        if (!focusId.startsWith("project-") || focusId.startsWith("project-focus:")) delete states[focusId];
        chat.encrypted_focus_phase_state = await encryptWithChatKey(JSON.stringify(states), chatKey);
      }
      stage = "persist_metadata";
      await chatDB.updateChat(chat);
      chatMetadataCache.invalidateChat(chatId);
      stage = "send_metadata";
      await webSocketService.sendMessage("update_encrypted_active_focus_id", {
        chat_id: chatId,
        encrypted_active_focus_id: encryptedFocusId,
      });
      stage = "dispatch_event";
      this.dispatchEvent(new CustomEvent("focusModeActivated", {
        detail: { chat_id: chatId, focus_id: focusId, project_name: projectName },
      }));
    } catch (error) {
      console.error(`[ProjectFocusActivation] failed stage=${stage} code=${
        error instanceof Error && error.message === "Focus activation chat is unavailable" ? "CHAT_UNAVAILABLE"
          : error instanceof Error && error.message === "Focus activation chat key is unavailable" ? "KEY_UNAVAILABLE"
          : error instanceof Error && error.message === "Focus activation chat key is unsafe for write" ? "KEY_UNSAFE"
          : "UNCLASSIFIED"
      }`);
      activeChatFocusStore.clearActiveFocus(chatId);
      throw error;
    }
  }

  constructor() {
    super();
    webSocketService.addEventListener("open", () => this.serverCapabilityGate.reset());
    webSocketService.addEventListener("close", () => this.serverCapabilityGate.reset());
    activeChatStore.subscribe((chatId) => {
      if (chatId === this.lastQueuedSnapshotChat) return;
      this.lastQueuedSnapshotChat = chatId;
      if (chatId) queueMicrotask(() => this.requestQueuedMessages(chatId));
    });
    this.addEventListener('aiTaskEnded', (event) => {
      const detail = (event as CustomEvent<{ chatId?: string; userMessageId?: string; status?: string }>).detail;
      // The server stops queueing followers behind an ended run; they wait for
      // this turn's encrypted reply row instead (personalChatTurnBarrier).
      if ((detail?.status === 'completed' || detail?.status === 'cancelled') && detail.chatId && detail.userMessageId) {
        markPersonalChatReplyEnded(detail.chatId, detail.userMessageId);
      }
      // Cancellation ends inference and playback, not encrypted persistence.
      // A partial reply can still be sealing or awaiting its canonical ACK;
      // keep successors fenced until that exact storage/recovery proof arrives.
      if (detail?.status === 'completed' || detail?.status === 'cancelled' || !detail?.chatId || !detail?.userMessageId) return;
      failPersonalChatMessage(detail.chatId, detail.userMessageId, new Error('The prior AI task ended before encrypted reply persistence.'));
    });
    this.addEventListener('aiTaskInitiated', (event) => {
      const chatId = (event as CustomEvent<{ chat_id?: string }>).detail?.chat_id;
      if (chatId) markPersonalChatReplyRunning(chatId);
    });
    this.registerWebSocketHandlers();
    // The connection event can precede chat-key hydration. Retry again after
    // real phased sync, when the saved local keys and chat metadata are ready.
    this.addEventListener("phasedSyncComplete", (event) => {
      const detail = (event as CustomEvent<{ synthetic?: boolean; reason?: string }>).detail;
      // A dropped first preflight leaves a new chat only in local encrypted
      // storage. The server reports zero chats, so cache-status recovery ends
      // with a synthetic timeout instead of a real phased-sync completion.
      // Retry that local journal after the timeout; row-level key checks still
      // keep unreadable messages pending. Other synthetic failures do not
      // establish enough sync authority to dispatch a turn.
      if (detail?.synthetic &&
          (detail.reason !== "timeout" || !this.hasCurrentConnectionCacheStatusCount ||
            this.cacheStatusServerChatCount !== 0 || !get(authStore).isAuthenticated ||
            get(isLoggingOut) || get(forcedLogoutInProgress))) return;
      void this.retryPendingMessages(true);
    });

    // Activity must survive sidebar unmounts. Read only running chats and their
    // ancestors, independently of the sidebar's recent-chat pagination window.
    queueMicrotask(() => {
      let generation = 0;
      let refreshTimer: ReturnType<typeof setTimeout> | undefined;
      const metadataRetries = new Map<string, number>();
      const requestedIds = this.activityRequestedIds;
      const refreshActivity = async () => {
        const current = ++generation;
        const identity = getWorkspaceCacheIdentity();
        const ids = get(runningChatIds);
        if (!ids.size) { activityChats.set([]); requestedIds.clear(); metadataRetries.clear(); return; }
        try {
          const chats = new Map<string, Chat>();
          await Promise.all([...ids].map(async id => {
            let next: string | null | undefined = id;
            const visited = new Set<string>();
            while (next && !visited.has(next)) {
              visited.add(next);
              let chat = await chatDB.getChat(next);
              if (!chat && !requestedIds.has(next)) {
                const missingId = next; requestedIds.add(missingId);
                try { await this.hydrateSidebarChats([missingId]); chat = await chatDB.getChat(missingId); }
                catch (error) { requestedIds.delete(missingId); console.warn('[ChatSyncService] Running chat metadata unavailable:', error); }
              }
              if (!chat) {
                requestedIds.delete(next);
                const attempts = metadataRetries.get(next) ?? 0;
                if (attempts < 5 && !refreshTimer) {
                  metadataRetries.set(next, attempts + 1);
                  refreshTimer = setTimeout(() => { refreshTimer = undefined; void refreshActivity(); }, Math.min(250 * 2 ** attempts, 2000));
                }
                break;
              }
              metadataRetries.delete(next);
              const parentId = chat.parent_id ?? this.activityAncestry.get(chat.chat_id)?.parent_id;
              chats.set(chat.chat_id, parentId ? { ...chat, parent_id: parentId } : chat);
              next = parentId;
            }
          }));
          if (current === generation && identity === getWorkspaceCacheIdentity()) activityChats.set([...chats.values()]);
        } catch (error) {
          console.error('[ChatSyncService] Could not load running chat ancestry:', error);
        }
      };
      this.reloadActivityChats = refreshActivity;
      runningChatIds.subscribe(ids => {
        this.activityRevision++;
        for (const id of this.activityFirstObserved.keys()) if (!ids.has(id)) this.activityFirstObserved.delete(id);
        for (const id of ids) if (!this.activityFirstObserved.has(id)) this.activityFirstObserved.set(id, Date.now());
        void refreshActivity();
      });
      this.addEventListener('chatUpdated', () => {
        if (!get(runningChatIds).size || refreshTimer) return;
        refreshTimer = setTimeout(() => { refreshTimer = undefined; void refreshActivity(); }, 100);
      });
    });

    // Listen for handlers being cleared (e.g., during logout)
    // and reset the registration flag so they can be re-registered on next login
    webSocketService.addEventListener("handlers_cleared", () => {
      clearApplicationPreviewSessions();
      chatSyncActivity.clear();
      resetRecoveryLifecycleImpl();
      setChatMetadataRecoveryCapabilityEnabled(false);
      console.warn(
        "[ChatSyncService] WebSocket handlers were cleared. Resetting registration flag.",
      );
      this.handlersRegistered = false;
      this.completedPersonalPhasedSocket = null;
      this.activeAITasks.clear();
      this.independentReplyViews.clear();
      this.closedIndependentReplyTasks.clear();
      this.activeSubChatIds.clear();
      this.activityRequestedIds.clear();
      subChatActivityIds.set(new Set());
      this.activityAncestry.clear();
      aiTypingStore.reset();
      activityChats.set([]);
      this.clearProjectFileExecutor(false);
      this.clearRemoteCommandClient(false);
      // Stop pending message retry on logout — without this, the interval
      // keeps running every 5s after logout, spamming "Skipping pending message retry"
      this.stopPendingMessageRetry();
    });

    // Activity can change during brief outages that never close the WebSocket.
    if (typeof window !== "undefined") {
      window.addEventListener("online", () => { void this.refreshChatActivity(); });
      window.addEventListener('focus', () => { if (this.webSocketConnected) void this.refreshChatActivity(); });
      window.addEventListener('userLoggingOut', () => {
        this.serverCapabilityGate.reset();
        this.completedPersonalPhasedSocket = null;
        this.resetCacheStatusCountEvidence();
        chatSyncActivity.clear();
      });
      window.addEventListener(TEAM_CONTEXT_CHANGED_EVENT, (event) => {
        const context = (event as CustomEvent<TeamContextSnapshot>).detail;
        void this.handleTeamContextChanged(context);
      });
    }

    // Defer websocketStatus subscription to avoid a Temporal Dead Zone (TDZ) crash
    // when this module is loaded as part of a circular import chain:
    //   authStore → authSessionActions → chatSyncService → authStore
    // In that chain, authStore's const binding hasn't been initialized yet when the
    // ChatSynchronizationService constructor runs. queueMicrotask defers until after
    // the synchronous module-evaluation stack completes, at which point authStore is
    // fully initialized. Behaviour is identical — the initial status check fires before
    // any user events, just one microtask later.
    queueMicrotask(() => {
    void import("./projectAuthoringNotificationService")
      .then(({ startProjectAuthoringNotifications }) => startProjectAuthoringNotifications())
      .catch(() => console.warn("[ChatSyncService] Project completion notifications unavailable"));
    websocketStatus.subscribe((storeState) => {
      const wasWebSocketConnected = this.webSocketConnected;
      this.webSocketConnected = storeState.status === "connected";
      if (wasWebSocketConnected !== this.webSocketConnected) {
        if (wasWebSocketConnected) suspendOpenedChatStartup(this.socketEpoch);
        this.socketEpoch++;
        this.pendingQueuedSnapshotSends.clear();
        this.outboundMessageSends.clear();
      }
      if (this.webSocketConnected) {
        // A default zero or a prior socket's status cannot authorize a local
        // pending turn after a synthetic completion.
        if (!wasWebSocketConnected) this.resetCacheStatusCountEvidence();
        console.warn("[ChatSyncService] WebSocket connected.");

        // CRITICAL: Re-register handlers on connection if they were cleared
        // This ensures sync works correctly after login without requiring a page reload
        this.registerWebSocketHandlers();

        // Dispatch event for components that need to know when WebSocket is ready
        this.dispatchEvent(new CustomEvent("webSocketConnected"));
        const visibleChatId = activeChatStore.get();
        if (visibleChatId) this.requestQueuedMessages(visibleChatId);

        // STREAM INTERRUPTION RECOVERY: If we had active AI streams when the
        // WebSocket disconnected, the final chunk was likely lost. Clear typing
        // indicators and notify ActiveChat so it can finalize interrupted messages.
        // The subsequent phased sync will deliver the persisted version of the message.
        if (this.activeAITasks.size > 0) {
          console.warn(
            `[ChatSyncService] Reconnected with ${this.activeAITasks.size} active AI task(s) - clearing interrupted streams`,
          );
          for (const [chatId, taskInfo] of Array.from(
            this.activeAITasks.entries(),
          )) {
            console.warn(
              `[ChatSyncService] Clearing interrupted AI stream for chat ${chatId} (task: ${taskInfo.taskId})`,
            );
            aiTypingStore.clearTypingForChat(chatId);
            this.dispatchEvent(
              new CustomEvent("aiStreamInterrupted", {
                detail: {
                  chatId,
                  taskId: taskInfo.taskId,
                  userMessageId: taskInfo.userMessageId,
                },
              }),
            );
          }
          this.activeAITasks.clear();
        }
        for (const view of this.independentReplyViews.values()) {
          this.dispatchEvent(new CustomEvent("aiStreamInterrupted", {
            detail: { ...view, independentReply: true },
          }));
        }
        this.independentReplyViews.clear();
        this.closedIndependentReplyTasks.clear();
        void this.refreshChatActivity();

        // Stop periodic retry since we're now connected
        this.stopPendingMessageRetry();

        // On the first connection, wait for real phased-sync completion so
        // saved chat keys are hydrated before decrypting pending user rows.
        // Later reconnects already have the initial key/sync context.
        if (this.hasCompletedInitialSync) {
          this.retryPendingMessages().catch((error) => {
            console.error("[ChatSyncService] Error retrying pending messages:", error);
          });
        }
        void import("./voiceCallMessages").then(({ retryPendingCallMessages }) =>
          retryPendingCallMessages()).catch((error) => {
          console.error("[ChatSyncService] Error retrying encrypted call messages:", error);
        }).then(() => import("./voiceCallEmptyChatCleanupQueue")).then(
          // Interrupted/crashed calls leave empty shells; retire them once the
          // lifecycle outbox above has flushed on this connection.
          ({ retryPendingEmptyVoiceCallCleanups }) => retryPendingEmptyVoiceCallCleanups(),
        ).catch((error) => {
          console.error("[ChatSyncService] Error retrying empty voice call cleanup:", error);
        });

        // Flush any encrypted embeds that couldn't be sent while offline
        flushPendingEmbedOperations().catch((error) => {
          console.error(
            "[ChatSyncService] Error flushing pending embed operations:",
            error,
          );
        });

        // Flush any chat deletions that were queued while offline.
        // This sends delete_chat for each pending ID and removes it from the queue.
        // Must run before phased sync so the server knows about the deletions.
        this.flushPendingChatDeletions().catch((error) => {
          console.error(
            "[ChatSyncService] Error flushing pending chat deletions:",
            error,
          );
        });

        // Flush AI responses that were dropped when the WS closed mid-stream.
        // Must run before phased sync so messages_v is incremented before the
        // sync compares server vs local version counts.
        this.flushPendingAIResponses().catch((error) => {
          console.error(
            "[ChatSyncService] Error flushing pending AI responses:",
            error,
          );
        });

        // Flush any offline changes (drafts, etc.) that were queued during disconnect
        sendOfflineChangesImpl().catch((error) => {
          console.error(
            "[ChatSyncService] Error sending offline changes:",
            error,
          );
        });

        if (this.cacheStatusRequestTimeout) {
          clearTimeout(this.cacheStatusRequestTimeout);
          this.cacheStatusRequestTimeout = null;
        }
        if (get(activeTeamId)) {
          // A restored Team has no account-cache status handshake. Start its
          // scoped sync directly on first connection and on reconnect.
          if (!this.initialSyncAttempted) {
            this.initialSyncAttempted = true;
            void this.startPhasedSync();
          }
        } else if (this.cachePrimed) {
          this.attemptInitialSync();
        } else {
          this.cacheStatusRequestTimeout = setTimeout(() => {
            if (!this.cachePrimed && this.webSocketConnected) {
              this.requestCacheStatus();
            }
          }, this.CACHE_STATUS_REQUEST_DELAY);
        }
      } else {
        // A lost transport cannot prove whether a terminal recovery ACK reached
        // this device. Reject queued dependents; they can retry after sync with
        // a fresh authoritative version instead of waiting indefinitely.
        if (wasWebSocketConnected) clearPersonalChatTurnBarriers();
        this.resetCacheStatusCountEvidence();
        console.warn(
          "[ChatSyncService] WebSocket disconnected or error.",
          { hasCompletedInitialSync: this.hasCompletedInitialSync },
        );
        this.rejectPendingProjectFileCommits("Project file connection closed");

        // Always clear in-progress sync state
        this.isSyncing = false;
        chatSyncActivity.clear();
        if (this.cacheStatusRequestTimeout) {
          clearTimeout(this.cacheStatusRequestTimeout);
          this.cacheStatusRequestTimeout = null;
        }

        // Clear cache status retry polling to prevent stale retries after reconnect
        this.clearCacheStatusRetry();

        // CRITICAL: Clear the phased sync timeout on disconnect to prevent stale timeouts
        // A new timeout will be started when connection is restored and sync starts again
        this.clearPhasedSyncTimeout();

        // During logout, always do a full reset so the next login starts fresh.
        const isLoggingOutNow =
          get(forcedLogoutInProgress) || get(isLoggingOut);
        if (isLoggingOutNow) aiHandlers.clearPendingQueuedRevisionsImpl();

        if (this.hasCompletedInitialSync && !isLoggingOutNow) {
          // SHORT DISCONNECT (pong timeout, brief network blip): Sync already completed
          // this session. Keep cachePrimed, but clear initialSyncAttempted so reconnect
          // can run the version-aware phased sync and discover events missed while the
          // socket was down, including draft-only chats created from another client.
          this.initialSyncAttempted = false;
          console.info(
            "[ChatSyncService] Preserving cache state and allowing reconnect sync.",
          );
        } else {
          // Reset hasCompletedInitialSync on logout so re-login does a full sync.
          if (isLoggingOutNow) {
            this.hasCompletedInitialSync = false;
          }
          // FIRST CONNECT or PRE-SYNC DISCONNECT: Full reset so the next connect
          // starts a fresh sync cycle.
          this.cachePrimed = false;
          this.initialSyncAttempted = false;
          // Reset phased sync state on disconnect so that when the device reconnects
          // (especially after a long sleep/offline period), a fresh sync cycle runs
          // properly. Without this reset, stale flags like initialSyncCompleted,
          // initialChatLoaded, and userMadeExplicitChoice could persist and prevent
          // Phase 1 auto-selection or skip the sync entirely.
          phasedSyncState.reset();
        }

        // Start periodic retry for pending messages when connection is lost
        // This ensures messages are automatically retried every few seconds.
        // Only start if authenticated — on cold boot without auth, websocketStatus
        // starts as "disconnected" but there are no pending messages to retry.
        if (get(authStore).isAuthenticated) {
          this.startPendingMessageRetry();
        }
      }
    });
    }); // end queueMicrotask
  }

  private handlersRegistered = false; // Prevent duplicate registration

  public installProjectFileExecutor(
    executor: BrowserProjectFileExecutor,
  ): () => void {
    if (this.projectFileExecutor === executor)
      return () => this.clearProjectFileExecutor(true, executor);
    this.clearProjectFileExecutor(false);
    this.projectFileExecutor = executor;
    setProjectFileJobsCapabilityEnabled(true);
    if (webSocketService.isConnected()) {
      webSocketService.forceReconnect("Project file executor installed");
    }
    return () => this.clearProjectFileExecutor(true, executor);
  }

  private clearProjectFileExecutor(
    reconnect: boolean,
    expected?: BrowserProjectFileExecutor,
  ): void {
    if (
      !this.projectFileExecutor ||
      (expected && this.projectFileExecutor !== expected)
    )
      return;
    const executor = this.projectFileExecutor;
    this.projectFileExecutor = null;
    executor.stop();
    this.rejectPendingProjectFileCommits("Project file executor stopped");
    setProjectFileJobsCapabilityEnabled(false);
    if (
      reconnect &&
      webSocketService.isConnected() &&
      get(authStore).isAuthenticated &&
      !get(isLoggingOut) &&
      !get(forcedLogoutInProgress)
    ) {
      webSocketService.forceReconnect("Project file executor removed");
    }
  }

  public installRemoteCommandClient(
    client: BrowserRemoteCommandClient,
  ): () => void {
    if (this.remoteCommandClient === client)
      return () => this.clearRemoteCommandClient(true, client);
    this.clearRemoteCommandClient(false);
    this.remoteCommandClient = client;
    setRemoteCommandJobsCapabilityEnabled(true);
    if (webSocketService.isConnected()) {
      webSocketService.forceReconnect("Remote command client installed");
    }
    return () => this.clearRemoteCommandClient(true, client);
  }

  public installProjectAgentClients(
    projectFileExecutor: BrowserProjectFileExecutor,
    remoteCommandClient: BrowserRemoteCommandClient,
  ): () => void {
    if (
      this.projectFileExecutor !== projectFileExecutor ||
      this.remoteCommandClient !== remoteCommandClient
    ) {
      const capabilitiesChanged =
        !this.projectFileExecutor || !this.remoteCommandClient;
      this.clearProjectFileExecutor(false);
      this.clearRemoteCommandClient(false);
      this.projectFileExecutor = projectFileExecutor;
      this.remoteCommandClient = remoteCommandClient;
      // Set both flags before opening/replacing a socket so even a cold-connect
      // URL cannot advertise only half of the installed Project agent runtime.
      setProjectFileJobsCapabilityEnabled(true);
      setRemoteCommandJobsCapabilityEnabled(true);
      if (
        capabilitiesChanged &&
        webSocketService.isConnected() &&
        get(authStore).isAuthenticated
      ) {
        webSocketService.forceReconnect("Project agent clients installed");
      }
    }
    return () => {
      const capabilitiesChanged =
        this.projectFileExecutor === projectFileExecutor ||
        this.remoteCommandClient === remoteCommandClient;
      this.clearProjectFileExecutor(false, projectFileExecutor);
      this.clearRemoteCommandClient(false, remoteCommandClient);
      if (
        capabilitiesChanged &&
        webSocketService.isConnected() &&
        get(authStore).isAuthenticated &&
        !get(isLoggingOut) &&
        !get(forcedLogoutInProgress)
      ) {
        webSocketService.forceReconnect("Project agent clients removed");
      }
    };
  }

  private clearRemoteCommandClient(
    reconnect: boolean,
    expected?: BrowserRemoteCommandClient,
  ): void {
    if (
      !this.remoteCommandClient ||
      (expected && this.remoteCommandClient !== expected)
    )
      return;
    const client = this.remoteCommandClient;
    this.remoteCommandClient = null;
    client.stop();
    setRemoteCommandJobsCapabilityEnabled(false);
    if (
      reconnect &&
      webSocketService.isConnected() &&
      get(authStore).isAuthenticated &&
      !get(isLoggingOut) &&
      !get(forcedLogoutInProgress)
    ) {
      webSocketService.forceReconnect("Remote command client removed");
    }
  }

  public sendRemoteCommandEvent = async (
    event: string,
    payload: Record<string, unknown>,
  ): Promise<void> => {
    const chatId = payload.chat_id;
    const isActiveChat =
      typeof chatId === "string" &&
      Boolean(chatId) &&
      activeChatStore.get() === chatId &&
      Boolean(chatKeyManager.getKeySync(chatId));
    const isOwnedContinuation =
      (event === "remote_command_stop" ||
        event === "remote_command_origin_completion") &&
      this.remoteCommandClient?.owns(payload) === true;
    if (
      !this.remoteCommandClient ||
      !REMOTE_COMMAND_ORIGIN_EVENTS.has(event) ||
      typeof chatId !== "string" ||
      !chatId ||
      (!isActiveChat && !isOwnedContinuation) ||
      !get(authStore).isAuthenticated ||
      get(isLoggingOut) ||
      get(forcedLogoutInProgress)
    ) {
      throw new Error("Remote command client is unavailable");
    }
    await webSocketService.sendMessage(event, payload);
  };

  private async forwardRemoteCommandEvent(
    kind: "review" | "event",
    payload: unknown,
  ): Promise<void> {
    if (
      !this.remoteCommandClient ||
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    )
      return;
    const chatId = (payload as Record<string, unknown>).chat_id;
    const isOwnedEvent =
      kind === "event" && this.remoteCommandClient.owns(payload);
    if (
      typeof chatId !== "string" ||
      !chatId ||
      (activeChatStore.get() !== chatId && !isOwnedEvent) ||
      get(isLoggingOut) ||
      get(forcedLogoutInProgress)
    )
      return;
    const chatKey = isOwnedEvent
      ? true
      : chatKeyManager.getKeySync(chatId) ??
        (await chatKeyManager.getKey(chatId));
    if (
      !chatKey ||
      (activeChatStore.get() !== chatId && !isOwnedEvent) ||
      !this.remoteCommandClient
    )
      return;
    try {
      await this.remoteCommandClient[kind](payload);
    } catch (error) {
      // The reason is a fixed validation/state code (never command text), so a
      // review that cannot be shown is diagnosable instead of silently lost.
      console.warn(
        `[ChatSyncService] Remote command ${kind} event failed: ${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  }

  private forwardRemoteCommandResponse(kind: string, payload: unknown): void {
    if (!this.remoteCommandClient) return;
    try {
      this.remoteCommandClient.response(kind, payload);
    } catch {
      console.warn("[ChatSyncService] Remote command response failed");
    }
  }

  public sendProjectFileExecutorEvent = async (
    event: string,
    payload: Record<string, unknown>,
  ): Promise<void> => {
    const chatId = payload.chat_id;
    if (
      !this.projectFileExecutor ||
      !PROJECT_FILE_EXECUTOR_EVENTS.has(event) ||
      typeof chatId !== "string" ||
      !chatId ||
      activeChatStore.get() !== chatId ||
      !chatKeyManager.getKeySync(chatId) ||
      !get(authStore).isAuthenticated ||
      get(isLoggingOut) ||
      get(forcedLogoutInProgress)
    ) {
      throw new Error("Project file executor is unavailable");
    }
    await webSocketService.sendMessage(event, payload);
    if (event === "project_file_operation_result" || event === "project_file_operation_reject") {
      this.dispatchEvent(new CustomEvent("projectFileProgress", { detail: {
        chatId, operationId: payload.operation_id,
        phase: event === "project_file_operation_result" ? phaseFromProjectFileResult(payload.status) : "failed",
      } }));
    }
  };

  public commitProjectFileRevision = async (
    payload: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    const chatId = payload.chat_id;
    if (
      !this.projectFileExecutor ||
      typeof chatId !== "string" ||
      !chatId ||
      activeChatStore.get() !== chatId ||
      !chatKeyManager.getKeySync(chatId) ||
      !get(authStore).isAuthenticated ||
      get(isLoggingOut) ||
      get(forcedLogoutInProgress)
    ) {
      throw new Error("Project file executor is unavailable");
    }
    const requestId = crypto.randomUUID();
    const response = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingProjectFileCommits.delete(requestId);
        reject(new Error("Project file commit response timed out"));
      }, PROJECT_FILE_COMMIT_TIMEOUT_MS);
      this.pendingProjectFileCommits.set(requestId, {
        resolve,
        reject,
        timeout,
      });
    });
    try {
      await webSocketService.sendMessage("commit_embed_revision", {
        ...payload,
        request_id: requestId,
      });
    } catch (error) {
      this.rejectPendingProjectFileCommit(
        requestId,
        error instanceof Error
          ? error
          : new Error("Project file commit failed"),
      );
    }
    return response;
  };

  private rejectPendingProjectFileCommit(
    requestId: string,
    error: Error,
  ): void {
    const pending = this.pendingProjectFileCommits.get(requestId);
    if (!pending) return;
    this.pendingProjectFileCommits.delete(requestId);
    clearTimeout(pending.timeout);
    pending.reject(error);
  }

  private rejectPendingProjectFileCommits(message: string): void {
    for (const requestId of Array.from(this.pendingProjectFileCommits.keys())) {
      this.rejectPendingProjectFileCommit(requestId, new Error(message));
    }
  }

  private async forwardProjectFileExecutorEvent(
    kind: "available" | "request",
    payload: unknown,
  ): Promise<void> {
    if (
      !this.projectFileExecutor ||
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload)
    )
      return;
    const chatId = (payload as Record<string, unknown>).chat_id;
    if (
      typeof chatId !== "string" ||
      !chatId ||
      activeChatStore.get() !== chatId ||
      get(isLoggingOut) ||
      get(forcedLogoutInProgress)
    )
      return;
    const chatKey =
      chatKeyManager.getKeySync(chatId) ??
      (await chatKeyManager.getKey(chatId));
    if (
      !chatKey ||
      activeChatStore.get() !== chatId ||
      !this.projectFileExecutor
    )
      return;
    const job = payload as Record<string, unknown>;
    const searchTarget = job.search_target ?? (job.arguments as Record<string, unknown> | undefined)?.target;
    this.dispatchEvent(new CustomEvent("projectFileProgress", { detail: {
      chatId, operationId: job.operation_id,
      operation: job.operation,
      searchTarget: searchTarget === "files" || searchTarget === "content" ? searchTarget : undefined,
      phase: kind === "request" ? "running" : "available",
    } }));
    try {
      await this.projectFileExecutor[kind](payload);
    } catch {
      console.warn(`[ChatSyncService] Project file ${kind} event failed`);
    }
  }

  private handleProjectFileCommitResult(payload: unknown): void {
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      return;
    const result = payload as Record<string, unknown>;
    const requestId = result.request_id;
    if (typeof requestId !== "string") return;
    const pending = this.pendingProjectFileCommits.get(requestId);
    if (!pending) return;
    this.pendingProjectFileCommits.delete(requestId);
    clearTimeout(pending.timeout);
    pending.resolve(result);
  }

  private isPayloadForActiveContext(payload: { team_id?: string | null; context_epoch?: number }): boolean {
    const activeContext = get(activeTeamContext);
    const activeContextTeamId = activeContext.teamId;
    const payloadTeamId = payload.team_id ?? null;
    const payloadEpochMatches =
      payload.context_epoch === undefined || payload.context_epoch === activeContext.epoch;
    if (payloadTeamId === activeContextTeamId && payloadEpochMatches) return true;
    console.info(
      `[ChatSyncService] Ignoring stale sync payload for ${payloadTeamId ?? "personal"}; active context is ${activeContextTeamId ?? "personal"}`,
    );
    return false;
  }

  private async handleTeamContextChanged(context: TeamContextSnapshot): Promise<void> {
    this.pendingQueuedSnapshotSends.clear();
    aiHandlers.clearPendingQueuedRevisionsImpl();
    this.lastQueuedSnapshotChat = null;
    void this.refreshChatActivity();
    chatSyncActivity.clear();
    this.clearPhasedSyncTimeout();
    this.cachePrimed = false;
    this.initialSyncAttempted = false;
    this.hasCompletedInitialSync = false;
    this.serverChatOrder = [];
    phasedSyncState.reset();
    activeChatStore.clearActiveChat();
    chatListCache.clear();
    chatMetadataCache.clearAll();
    this.dispatchEvent(new CustomEvent("teamContextChanged", { detail: context }));

    if (this.webSocketConnected && get(authStore).isAuthenticated) {
      if (context.teamId) {
        // Team sync reads its own scoped data; account cache status does not
        // describe Team readiness.
        this.initialSyncAttempted = true;
        await this.startPhasedSync();
      } else {
        // Returning to Personal must use the account-cache handshake again.
        // The switch reset cachePrimed, and phased_sync_complete does not set it.
        await this.requestCacheStatus();
      }
    }
  }

  private async handleTeamChatMessageCreated(
    payload: TeamChatMessageCreatedPayload,
  ): Promise<void> {
    await chatUpdateHandlers.handleTeamChatMessageCreatedImpl(
      this, payload,
      () => this.isPayloadForActiveContext(payload),
    );
    await aiHandlers.flushPendingQueuedMessageImpl(this, payload.message_id);
  }

  private handleTeamAIProcessing(payload: TeamAIProcessingPayload): void {
    if (!this.isPayloadForActiveContext(payload)) return;
    aiHandlers.handleAITaskInitiatedImpl(this, {
      chat_id: payload.chat_id,
      user_message_id: payload.message_id,
      ai_task_id: payload.ai_task_id,
      status: "processing_started",
    });
  }

  private async handleTeamAIResponseCompleted(
    payload: TeamAIResponseCompletedPayload,
  ): Promise<void> {
    await chatUpdateHandlers.handleTeamAIResponseCompletedImpl(
      this, payload, () => this.isPayloadForActiveContext(payload),
    );
  }

  private registerWebSocketHandlers() {
    // CRITICAL FIX: Prevent duplicate handler registration
    // This can happen due to HMR (Hot Module Reload) during development
    // or multiple instances being created accidentally
    if (this.handlersRegistered) {
      console.warn(
        "[ChatSyncService] Handlers already registered, skipping duplicate registration",
      );
      return;
    }

    this.handlersRegistered = true;
    // Lifecycle ACK must be observed before the first recovery discovery page.
    prepareRecoveryLifecycleImpl(this);

    webSocketService.on("server_capabilities", (payload) => {
      if (webSocketService.isConnected()) this.serverCapabilityGate.accept(payload);
    });

    webSocketService.on("project_focus_catalog_requested", async (payload) => {
      const event = payload as { chat_id?: string; request_id?: string; project_id?: string; team_id?: string | null };
      if (!event?.chat_id || !event.request_id || !event.project_id) return;
      if (activeChatStore.get() !== event.chat_id) {
        await webSocketService.sendMessage("project_focus_catalog_result", {
          chat_id: event.chat_id, request_id: event.request_id, project_id: event.project_id,
          focuses: null,
        });
        return;
      }
      try {
        const { collectSelectedProjectFocusRoutingCatalog } = await import("./agenticProjectContextService");
        const focuses = await collectSelectedProjectFocusRoutingCatalog(event.project_id, event.team_id);
        await webSocketService.sendMessage("project_focus_catalog_result", {
          chat_id: event.chat_id, request_id: event.request_id, project_id: event.project_id, focuses,
        });
      } catch {
        await webSocketService.sendMessage("project_focus_catalog_result", {
          chat_id: event.chat_id, request_id: event.request_id, project_id: event.project_id,
          focuses: null,
        });
      }
    });

    webSocketService.on("project_file_operation_available", (payload) => {
      void this.forwardProjectFileExecutorEvent("available", payload);
    });
    webSocketService.on("project_file_operation_request", (payload) => {
      void this.forwardProjectFileExecutorEvent("request", payload);
    });
    webSocketService.on("project_file_operation_paused", (payload) => {
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
      const job = payload as Record<string, unknown>;
      if (typeof job.chat_id !== "string" || activeChatStore.get() !== job.chat_id) return;
      this.dispatchEvent(new CustomEvent("projectFileProgress", { detail: {
        chatId: job.chat_id, operationId: job.operation_id, phase: "failed",
      } }));
    });
    webSocketService.on("commit_embed_revision_result", (payload) => {
      this.handleProjectFileCommitResult(payload);
    });
    webSocketService.on("remote_command_review_required", (payload) => {
      void this.forwardRemoteCommandEvent("review", payload);
    });
    webSocketService.on("remote_command_event", (payload) => {
      void this.forwardRemoteCommandEvent("event", payload);
    });
    for (const responseType of [
      "remote_command_prepared",
      "remote_command_rejected",
      "remote_command_stop_ack",
      "remote_command_origin_completion_ack",
      "remote_command_error",
    ]) {
      webSocketService.on(responseType, (payload) => {
        this.forwardRemoteCommandResponse(responseType, payload);
      });
    }

    webSocketService.on("initial_sync_response", (payload) =>
      coreSyncHandlers.handleInitialSyncResponseImpl(
        this,
        payload as InitialSyncResponsePayload,
      ),
    );
    webSocketService.on("initial_sync_error", (payload) =>
      coreSyncHandlers.handleInitialSyncErrorImpl(
        this,
        payload as { message: string },
      ),
    );
    webSocketService.on("chat_startup_opened_ready", (payload) => {
      const ready = payload as {
        team_id?: string | null;
        context_epoch?: number;
        offline_chat_ids?: string[];
        messages_versions?: unknown;
      };
      const ids = ready.offline_chat_ids;
      if (!this.webSocketConnected || !get(authStore).isAuthenticated ||
          typeof ready.context_epoch !== "number" || !Array.isArray(ids) ||
          !this.isPayloadForActiveContext(ready)) return;
      const scope = { teamId: ready.team_id ?? null, contextEpoch: ready.context_epoch };
      void offerOpenedChatStartup(ids, scope, this.socketEpoch, ready.messages_versions).catch((error: unknown) => {
        if (!(error instanceof Error && error.message === "cancelled")) {
          console.warn("[ChatSyncService] Recent offline history is incomplete.");
        }
      });
    });
    webSocketService.on("phase_1_last_chat_ready", (payload) => {
      const typedPayload = payload as Phase1LastChatPayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      void coreSyncHandlers.handlePhase1LastChatImpl(this, typedPayload);
    });
    webSocketService.on("phase_1b_chat_content_ready", (payload) => {
      const typedPayload = payload as Phase1bChatContentPayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      void coreSyncHandlers.handlePhase1bChatContentImpl(this, typedPayload);
    });
    webSocketService.on("cache_primed", (payload) => {
      if (get(activeTeamId)) return; // Account cache state cannot start Team sync.
      coreSyncHandlers.handleCachePrimedImpl(
        this,
        payload as CachePrimedPayload,
      );
    });
    webSocketService.on("cache_status_response", (payload) => {
      if (get(activeTeamId)) return;
      coreSyncHandlers.handleCacheStatusResponseImpl(
        this,
        payload as CacheStatusResponsePayload,
      );
    });

    // Phased sync event handlers (delegated to chatSyncServiceHandlersPhasedSync.ts)
    webSocketService.on("phase_2_last_20_chats_ready", (payload) => {
      const typedPayload = payload as Phase2RecentChatsPayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      void phasedSyncHandlers.handlePhase2RecentChatsImpl(this, typedPayload);
    });
    webSocketService.on("background_message_sync", (payload) => {
      const typedPayload = payload as BackgroundMessageSyncPayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      void phasedSyncHandlers.handleBackgroundMessageSyncImpl(this, typedPayload);
    });
    // Legacy Phase 3 handler kept for backwards compatibility
    webSocketService.on("phase_3_last_100_chats_ready", (payload) => {
      const typedPayload = payload as Phase3FullSyncPayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      void phasedSyncHandlers.handlePhase3FullSyncImpl(this, typedPayload);
    });
    webSocketService.on("load_more_chats_response", (payload) => {
      const typedPayload = payload as LoadMoreChatsResponsePayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      void phasedSyncHandlers.handleLoadMoreChatsResponseImpl(this, typedPayload);
    });
    webSocketService.on("sync_metadata_chats_response", (payload) => {
      const typedPayload = payload as MetadataChatsResponsePayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      void phasedSyncHandlers.handleSyncMetadataChatsResponseImpl(this, typedPayload);
    });
    webSocketService.on("phased_sync_complete", (payload) => {
      const typedPayload = payload as PhasedSyncCompletePayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      const workspace = getWorkspaceCacheIdentity();
      const completedSocket = this.socketEpoch;
      if (this.webSocketConnected && workspace && !typedPayload.team_id &&
          typeof typedPayload.context_epoch === "number" && typedPayload.phase === "all" &&
          this.serverCapabilityGate.supportsPersonalOpenedChatStartup()) {
        this.completedPersonalPhasedSocket = { workspace, epoch: this.socketEpoch };
      }
      void phasedSyncHandlers.handlePhasedSyncCompleteImpl(this, typedPayload).then(() => {
        const chatId = activeChatStore.get();
        if (chatId) this.requestQueuedMessages(chatId);
        // A reconnect can start replay before draft chat metadata is restored.
        // Recheck at completion on the same socket and workspace; a submitted
        // batch still reserves its rows, so this cannot duplicate that batch.
        if (typedPayload.phase === "all" && this.webSocketConnected && workspace &&
            this.socketEpoch === completedSocket && getWorkspaceCacheIdentity() === workspace) {
          void this.sendOfflineChanges().catch((error) => {
            console.warn("[ChatSyncService] Offline replay after chat sync failed:", error);
          });
        }
      });
    });
    webSocketService.on("phased_sync_retryable_error", (payload) => {
      const typedPayload = payload as PhasedSyncRetryablePayload;
      if (!this.isPayloadForActiveContext(typedPayload)) return;
      handlePhasedSyncRetryableErrorImpl(this, typedPayload);
    });
    webSocketService.on("sync_status_response", (payload) => {
      if (get(activeTeamId)) return;
      void phasedSyncHandlers.handleSyncStatusResponseImpl(
        this,
        payload as SyncStatusResponsePayload,
      );
    });
    webSocketService.on("team_chat_message_created", (payload) => {
      void this.handleTeamChatMessageCreated(payload as TeamChatMessageCreatedPayload);
    });
    webSocketService.on("team_chat_created", (payload) => {
      const created = payload as { team_id: string; chat: Partial<Chat> & { id?: string } };
      void chatUpdateHandlers.handleTeamChatCreatedImpl(
        this, created, () => this.isPayloadForActiveContext(created),
      );
    });
    webSocketService.on("team_ai_processing", (payload) => {
      this.handleTeamAIProcessing(payload as TeamAIProcessingPayload);
    });
    webSocketService.on("team_ai_response_completed", (payload) => {
      void this.handleTeamAIResponseCompleted(payload as TeamAIResponseCompletedPayload);
    });
    webSocketService.on("chat_title_updated", (payload) =>
      chatUpdateHandlers.handleChatTitleUpdatedImpl(
        this,
        payload as ChatTitleUpdatedPayload,
      ),
    );
    webSocketService.on("chat_draft_updated", (payload) =>
      chatUpdateHandlers.handleChatDraftUpdatedImpl(
        this,
        payload as ChatDraftUpdatedPayload,
      ),
    );
    // Handle draft deletion broadcasts from other devices
    webSocketService.on("draft_deleted", (payload) =>
      chatUpdateHandlers.handleDraftDeletedImpl(
        this,
        payload as { chat_id: string; draft_v?: number },
      ),
    );
    webSocketService.on("new_chat_message", async (payload) => {
      await chatUpdateHandlers.handleNewChatMessageImpl(
        this,
        payload as Parameters<typeof chatUpdateHandlers.handleNewChatMessageImpl>[1],
      );
      const messageId = (payload as { message_id?: string }).message_id;
      if (messageId) await aiHandlers.flushPendingQueuedMessageImpl(this, messageId);
    }); // Handler for new chat messages from other devices
    webSocketService.on("chat_message_added", async (payload) => {
      await chatUpdateHandlers.handleChatMessageReceivedImpl(
        this,
        payload as ChatMessageReceivedPayload,
      );
      const messageId = (payload as ChatMessageReceivedPayload).message?.message_id;
      if (messageId) await aiHandlers.flushPendingQueuedMessageImpl(this, messageId);
    });
    webSocketService.on("chat_message_confirmed", (payload) =>
      chatUpdateHandlers.handleChatMessageConfirmedImpl(
        this,
        payload as ChatMessageConfirmedPayload,
      ),
    );
    webSocketService.on("chat_deleted", (payload) =>
      chatUpdateHandlers.handleChatDeletedImpl(
        this,
        payload as ChatDeletedPayload,
      ),
    );
    // Handle read status sync from other devices (cross-device unread badge sync)
    webSocketService.on("chat_read_status_updated", (payload) =>
      chatUpdateHandlers.handleChatReadStatusUpdatedImpl(
        this,
        payload as { chat_id: string; unread_count: number },
      ),
    );
    // Handle pinned status sync from other devices (cross-device pin/unpin)
    webSocketService.on("chat_pinned_updated", (payload) =>
      chatUpdateHandlers.handleChatPinnedUpdatedImpl(
        this,
        payload as { chat_id: string; pinned: boolean },
      ),
    );
    // Handle single message deletion (broadcast from server to all devices)
    webSocketService.on("message_deleted", (payload) => {
      const { chat_id, message_id, embed_ids_to_delete } =
        payload as MessageDeletedPayload;
      console.warn(
        `[ChatSyncService] Received message_deleted for message ${message_id} in chat ${chat_id}` +
          (embed_ids_to_delete?.length
            ? ` (${embed_ids_to_delete.length} embeds to delete)`
            : ""),
      );
      // Delete from IndexedDB (idempotent - no error if already deleted)
      chatDB
        .deleteMessage(message_id)
        .then(async () => {
          // Delete associated embeds from IndexedDB (if any)
          if (embed_ids_to_delete && embed_ids_to_delete.length > 0) {
            try {
              const { embedStore } = await import("./embedStore");
              for (const embedId of embed_ids_to_delete) {
                try {
                  await embedStore.deleteEmbed(embedId);
                } catch (embedErr) {
                  console.warn(
                    `[ChatSyncService] Failed to delete embed ${embedId} from IndexedDB on broadcast:`,
                    embedErr,
                  );
                }
              }
              console.warn(
                `[ChatSyncService] Deleted ${embed_ids_to_delete.length} embeds from IndexedDB on broadcast`,
              );
            } catch (importErr) {
              console.error(
                "[ChatSyncService] Failed to import embedStore for embed cleanup:",
                importErr,
              );
            }
          }

          // Cascade cleanup: remove any highlights tied to this message so
          // the ChatHeader pill count doesn't stay stuck and the in-memory
          // store matches IDB.
          try {
            const [{ deleteHighlightsForMessage }, { clearHighlightsForMessage }] =
              await Promise.all([
                import("./db/messageHighlights"),
                import("../stores/messageHighlightsStore"),
              ]);
            await deleteHighlightsForMessage(chatDB, chat_id, message_id);
            clearHighlightsForMessage(chat_id, message_id);
          } catch (highlightErr) {
            console.warn(
              "[ChatSyncService] Failed to cascade-delete highlights for message",
              message_id,
              highlightErr,
            );
          }

          // Dispatch event so UI components (ChatHistory, ActiveChat) can react
          this.dispatchEvent(
            new CustomEvent("messageDeleted", {
              detail: { chatId: chat_id, messageId: message_id },
            }),
          );
        })
        .catch((err) => {
          console.error(
            `[ChatSyncService] Error deleting message ${message_id} from IndexedDB on broadcast:`,
            err,
          );
        });
    });
    // Handle message_highlight_{added,updated,removed} broadcasts. These sync
    // the annotation layer across the author's own devices and (via the next
    // phased-sync load) to shared-chat viewers. Each inbound event is decrypted
    // with the chat key and written to IndexedDB + the in-memory store.
    webSocketService.on("message_highlight_added", (payload) => {
      void import("./handlersMessageHighlights").then((m) =>
        m.handleMessageHighlightAddedImpl(payload),
      );
    });
    webSocketService.on("message_highlight_updated", (payload) => {
      void import("./handlersMessageHighlights").then((m) =>
        m.handleMessageHighlightUpdatedImpl(payload),
      );
    });
    webSocketService.on("message_highlight_removed", (payload) => {
      void import("./handlersMessageHighlights").then((m) =>
        m.handleMessageHighlightRemovedImpl(payload),
      );
    });
    webSocketService.on("code_run_output_synced", (payload) => {
      void import("./handlersCodeRunOutputs").then((m) =>
        m.handleCodeRunOutputSyncedImpl(payload),
      );
    });
    webSocketService.on("code_run_outputs_sync_ready", (payload) => {
      const outputs = (payload as { outputs?: unknown[] })?.outputs ?? [];
      void import("./handlersCodeRunOutputs").then((m) =>
        Promise.all(outputs.map((output) => m.handleCodeRunOutputSyncedImpl(output))),
      );
    });
    webSocketService.on("notebook_run_output_synced", (payload) => {
      void import("./handlersNotebookRunOutputs").then((m) =>
        m.handleNotebookRunOutputSyncedImpl(payload),
      );
    });
    webSocketService.on("notebook_run_outputs_sync_ready", (payload) => {
      const outputs = (payload as { outputs?: unknown[] })?.outputs ?? [];
      void import("./handlersNotebookRunOutputs").then((m) =>
        Promise.all(outputs.map((output) => m.handleNotebookRunOutputSyncedImpl(output))),
      );
    });
    // Handle draft_embed_deleted broadcast from other devices:
    // Another device deleted an uploaded file from the message draft — clean up
    // the local IndexedDB EmbedStore entry so it doesn't accumulate indefinitely.
    webSocketService.on("draft_embed_deleted", (payload) => {
      const { embed_id } = payload as { embed_id: string; chat_id?: string };
      if (!embed_id) return;
      console.warn(
        `[ChatSyncService] Received draft_embed_deleted for embed ${embed_id} — cleaning up IndexedDB`,
      );
      import("./embedStore")
        .then(({ embedStore }) => embedStore.deleteEmbed(embed_id))
        .catch((err) => {
          console.warn(
            `[ChatSyncService] Failed to delete draft embed ${embed_id} from IndexedDB on broadcast:`,
            err,
          );
        });
    });
    // Handle encrypted_chat_metadata updates (e.g., when chat is hidden/unhidden on another device)
    webSocketService.on("encrypted_chat_metadata", (payload) =>
      chatUpdateHandlers.handleEncryptedChatMetadataImpl(
        this,
        payload as {
          chat_id: string;
          encrypted_chat_key?: string;
          versions?: {
            messages_v?: number;
            title_v?: number;
            draft_v?: number;
          };
        },
      ),
    );
    webSocketService.on("call_message_changed", async (payload) => {
      const { applyCallMessageChanged } = await import("./voiceCallMessages");
      await applyCallMessageChanged(payload as Record<string, unknown>);
    });
    // Note: chat_metadata_for_encryption handler removed - using ai_typing_started for dual-phase architecture
    webSocketService.on("offline_sync_complete", (payload) =>
      coreSyncHandlers.handleOfflineSyncCompleteImpl(
        this,
        payload as OfflineSyncCompletePayload,
      ),
    );
    webSocketService.on("chat_content_batch_response", (payload) =>
      coreSyncHandlers.handleChatContentBatchResponseImpl(
        this,
        payload as ChatContentBatchResponsePayload,
      ),
    );

    webSocketService.on("ai_message_update", (payload) =>
      aiHandlers.handleAIMessageUpdateImpl(
        this,
        payload as AIMessageUpdatePayload,
      ),
    );
    webSocketService.on("ai_background_response_completed", (payload) =>
      aiHandlers.handleAIBackgroundResponseCompletedImpl(
        this,
        payload as AIBackgroundResponseCompletedPayload,
      ),
    );
    webSocketService.on("ai_typing_started", (payload) =>
      aiHandlers.handleAITypingStartedImpl(
        this,
        payload as AITypingStartedPayload,
      ),
    );
    webSocketService.on("spawn_sub_chats", (payload) =>
      aiHandlers.handleSpawnSubChatsImpl(
        this,
        payload as {
          type: "spawn_sub_chats";
          chat_id: string;
          sub_chats: Array<{
            id: string;
            user_message_id: string;
            prompt: string;
            title?: string;
            category?: string;
            icon?: string;
            wait_for_completion?: boolean;
          }>;
        },
      ),
    );
    webSocketService.on("sub_chat_confirmation_required", (payload) =>
      aiHandlers.handleSubChatConfirmationRequiredImpl(
        payload as {
          type: "sub_chat_confirmation_required";
          chat_id: string;
          task_id: string;
          message_id: string;
          sub_chats: Array<{
            id: string;
            user_message_id: string;
            prompt: string;
            wait_for_completion?: boolean;
          }>;
          max_auto_sub_chats?: number;
          max_direct_sub_chats?: number;
          existing_sub_chats?: number;
          remaining_sub_chats?: number;
        },
      ),
    );
    webSocketService.on("sub_chat_confirmation_resolved", (payload) =>
      aiHandlers.handleSubChatConfirmationResolvedImpl(
        payload as {
          chat_id: string;
          task_id: string;
          status: "approved" | "cancelled" | "expired" | "limit_exceeded";
          message?: string;
          approved_count?: number;
        },
      ),
    );
    webSocketService.on("sub_chat_progress", (payload) =>
      aiHandlers.handleSubChatProgressImpl(
        this,
        payload as {
          type: "sub_chat_progress";
          chat_id: string;
          task_id?: string;
          message_id?: string;
          execution_mode?: "parallel" | "sequential";
          status?: "running" | "stopping" | "stopped" | "completed";
          total?: number;
          completed?: number;
          active_sub_chat_id?: string | null;
        },
      ),
    );
    webSocketService.on("sub_chat_completed", (payload) =>
      aiHandlers.handleSubChatCompletedImpl(
        this,
        payload as {
          type: "sub_chat_completed";
          chat_id: string;
          parent_id?: string;
          message_id?: string;
          task_id?: string;
          summary?: string;
        },
      ),
    );
    webSocketService.on("awaiting_sub_chats_completion", (payload) =>
      aiHandlers.handleAwaitingSubChatsCompletionImpl(
        this,
        payload as {
          type: "awaiting_sub_chats_completion";
          chat_id: string;
          task_id?: string;
          message_id?: string;
        },
      ),
    );
    webSocketService.on("awaiting_user_input", (payload) =>
      aiHandlers.handleAwaitingUserInputImpl(
        this,
        payload as {
          type: "awaiting_user_input";
          chat_id: string;
          parent_id?: string;
          message_id: string;
          task_id?: string;
          user_message_id?: string;
          question: string;
        },
      ),
    );
    // Real-time preprocessing step events: title_generated, mate_selected, model_selected.
    // These arrive in a burst after the single preprocessing LLM call resolves.
    // The handler dispatches a "preprocessingStep" CustomEvent for ActiveChat.svelte to consume.
    webSocketService.on("preprocessing_step", (payload) =>
      aiHandlers.handlePreprocessingStepImpl(
        this,
        payload as import("../types/chat").PreprocessorStepResult,
      ),
    );
    webSocketService.on("ai_typing_ended", (payload) =>
      aiHandlers.handleAITypingEndedImpl(
        this,
        payload as { chat_id: string; message_id: string },
      ),
    );
    webSocketService.on("request_chat_history", (payload) =>
      aiHandlers.handleRequestChatHistoryImpl(
        this,
        payload as { chat_id: string; reason: string; message?: string },
      ),
    );
    webSocketService.on("application_preview_status", handleApplicationPreviewStatusUpdate);
    webSocketService.on("embed_update", (payload) =>
      aiHandlers.handleEmbedUpdateImpl(
        this,
        payload as import("../types/chat").EmbedUpdatePayload,
      ),
    );
    webSocketService.on("send_embed_data", (payload) =>
      aiHandlers.handleSendEmbedDataImpl(this, payload as SendEmbedDataPayload),
    );

    // Thinking/Reasoning handlers for thinking models (Gemini, Anthropic Claude)
    webSocketService.on("thinking_chunk", (payload) =>
      aiHandlers.handleAIThinkingChunkImpl(
        this,
        payload as import("../types/chat").AIThinkingChunkPayload,
      ),
    );
    webSocketService.on("thinking_complete", (payload) =>
      aiHandlers.handleAIThinkingCompleteImpl(
        this,
        payload as import("../types/chat").AIThinkingCompletePayload,
      ),
    );

    // Handle daily inspiration deliveries from server.
    // Sent both on-connect (pending delivery) and after background Celery generation.
    // Payload: { inspirations: DailyInspiration[], user_id: string }
    webSocketService.on("daily_inspiration", (payload) =>
      aiHandlers.handleDailyInspirationImpl(
        this,
        payload as {
          inspirations: import("../stores/dailyInspirationStore").DailyInspiration[];
          user_id: string;
        },
      ),
    );

    // SYNC-01: Key delivery confirmation from server.
    // When another device ACKs key receipt, the server relays key_delivery_confirmed
    // to all other devices. This is purely observational — no action needed.
    webSocketService.on("key_delivery_confirmed", (payload) => {
      const { chat_id, device_hash } = payload as {
        chat_id: string;
        device_hash: string;
      };
      console.info(
        `[KeyDelivery] Device ${device_hash?.slice(0, 8)} confirmed key for chat ${chat_id}`,
      );
    });

    // Handle real-time last_opened_updated broadcast from another device.
    // When the user opens a chat on Device A, the server broadcasts this event to all
    // other connected devices (Device B, C...) so they can update their resume card
    // immediately without waiting for the next login/reconnect Phase 1 sync.
    // Payload: { chat_id: string }
    webSocketService.on("last_opened_updated", (payload) => {
      const { chat_id } = payload as { chat_id: string };
      if (!chat_id) return;

      console.warn(
        `[ChatSyncService] Received last_opened_updated from another device: ${chat_id}`,
      );

      // Update IndexedDB and userProfile store (mirrors sendSetActiveChatImpl local write)
      (async () => {
        try {
          const { userDB } = await import("./userDB");
          const { updateProfile } = await import("../stores/userProfile");

          await userDB.updateUserData({ last_opened: chat_id });
          updateProfile({ last_opened: chat_id });

          console.warn(
            `[ChatSyncService] Updated last_opened in IndexedDB and profile store from cross-device broadcast: ${chat_id}`,
          );

          // If the chat is already in IndexedDB, update the phasedSyncState resume card
          // so the welcome screen shows the up-to-date "Continue where you left off" card.
          // This only applies when the user is on the welcome/new-chat screen.
          const { phasedSyncState, NEW_CHAT_SENTINEL } =
            await import("../stores/phasedSyncStateStore");
          const { chatDB } = await import("./db");
          const currentChatId = get(phasedSyncState).currentActiveChatId;
          const isOnWelcomeScreen =
            currentChatId === null || currentChatId === NEW_CHAT_SENTINEL;

          // Check if user is actually viewing a chat (not just a stale URL hash).
          // Use phasedSyncState.currentActiveChatId as the source of truth since it
          // is explicitly set/cleared by the UI, unlike activeChatStore which can
          // retain a stale value from the URL hash fragment after navigation.
          if (!isOnWelcomeScreen) {
            console.warn(
              `[ChatSyncService] Skipping resume card update from last_opened_updated — user is in active chat (currentActiveChatId: ${currentChatId})`,
            );
            return;
          }

          // User is on welcome/new-chat screen — update the resume card
          {
            const chat = await chatDB.getChat(chat_id);
            if (chat) {
              // Decrypt title, category, icon for the resume card display
              let displayTitle = chat.title || "Untitled Chat";
              let displayCategory = chat.category || null;
              let displayIcon = chat.icon || null;

              try {
                const { decryptWithChatKey } = await import("./encryption/MessageEncryptor");
                const { decryptChatKeyWithMasterKey } = await import("./encryption/MetadataEncryptor");
                let chatKey = await chatKeyManager.getKey(chat_id);
                if (!chatKey && chat.encrypted_chat_key) {
                  chatKey = await decryptChatKeyWithMasterKey(
                    chat.encrypted_chat_key,
                  );
                  if (chatKey) chatDB.setChatKey(chat_id, chatKey);
                }
                if (chatKey) {
                  if (chat.encrypted_title) {
                    try {
                      displayTitle =
                        (await decryptWithChatKey(
                          chat.encrypted_title,
                          chatKey,
                        )) || displayTitle;
                    } catch {
                      /* fall through */
                    }
                  }
                  if (chat.encrypted_category) {
                    try {
                      displayCategory = await decryptWithChatKey(
                        chat.encrypted_category,
                        chatKey,
                      );
                    } catch {
                      /* fall through */
                    }
                  }
                  if (chat.encrypted_icon) {
                    try {
                      displayIcon = await decryptWithChatKey(
                        chat.encrypted_icon,
                        chatKey,
                      );
                    } catch {
                      /* fall through */
                    }
                  }
                }
              } catch (decryptErr) {
                console.warn(
                  "[ChatSyncService] Failed to decrypt fields for last_opened_updated resume card:",
                  decryptErr,
                );
              }

              // Use force=true to bypass the stale currentActiveChatId guard.
              // We already verified the user is on the welcome screen above via
              // phasedSyncState.currentActiveChatId check. The guard inside
              // setResumeChatData uses the same field, which may retain a stale
              // chat ID from a previous navigation — force bypasses that.
              phasedSyncState.setResumeChatData(
                chat,
                displayTitle,
                displayCategory,
                displayIcon,
                true, // force — caller verified user is on welcome screen
              );
              console.warn(
                `[ChatSyncService] Updated resume card from cross-device last_opened_updated: "${displayTitle}" (${chat_id})`,
              );
            }
            // If the chat isn't in IndexedDB yet, the userProfile.last_opened update above
            // will cause ActiveChat.svelte's $effect to retry loading it from IndexedDB.
          }
        } catch (error) {
          console.error(
            "[ChatSyncService] Error handling last_opened_updated:",
            error,
          );
        }
      })();
    });

    // Handle real-time inspiration_opened broadcast from any device (including self).
    // When the user opens a Daily Inspiration chat, the REST endpoint broadcasts this
    // event to ALL connected devices. The handler in chatSyncServiceHandlersAI guards
    // against self-echo by checking whether the inspiration is already opened locally.
    // Payload: { inspiration_id: string, opened_chat_id: string }
    webSocketService.on("inspiration_opened", (payload) =>
      aiHandlers.handleInspirationOpenedImpl(
        this,
        payload as { inspiration_id: string; opened_chat_id: string },
      ),
    );

    // Recovery availability can arrive immediately after connection establishment.
    // Register its already-loaded handler before any dynamic handler imports so an
    // available sealed completion is never dropped.
    webSocketService.on("metadata_jobs_available", (payload) =>
      handleMetadataJobsAvailableImpl(this, payload as Parameters<typeof handleMetadataJobsAvailableImpl>[1]),
    );
    setChatMetadataRecoveryCapabilityEnabled(true);
    webSocketService.on("recovery_jobs_available", (payload) =>
      handleRecoveryJobsAvailableImpl(
        this,
        payload as Parameters<typeof handleRecoveryJobsAvailableImpl>[1],
      ),
    );
    webSocketService.on("recovery_outputs_available", (payload) =>
      handleRecoveryOutputsAvailableImpl(
        this,
        payload as Parameters<typeof handleRecoveryOutputsAvailableImpl>[1],
      ),
    );

    // IMPORTANT: "request_app_settings_memories" and "dismiss_app_settings_memories_dialog"
    // are registered synchronously (not inside a dynamic import .then()) to avoid a race
    // condition where the server sends these events immediately after the AI task completes —
    // before the dynamic import has resolved. If the handler is not yet registered when the
    // message arrives, the WebSocket service silently drops it and the permission dialog
    // never appears (user sees infinite typing indicator instead).
    // Same pattern as "focus_mode_activated" below — see that comment for full explanation.
    webSocketService.on("request_app_settings_memories", (payload) => {
      import("./chatSyncServiceHandlersAppSettings").then((module) =>
        module.handleRequestAppSettingsMemoriesImpl(
          this,
          payload as Parameters<typeof module.handleRequestAppSettingsMemoriesImpl>[1],
        ),
      );
    });
    webSocketService.on("request_e2b_upload_consent", (payload) => {
      import("./chatSyncServiceHandlersE2bConsent").then((module) =>
        module.handleRequestE2bUploadConsentImpl(
          this,
          payload as Parameters<typeof module.handleRequestE2bUploadConsentImpl>[1],
        ),
      );
    });
    webSocketService.on("e2b_upload_consent_updated", (payload) => {
      import("./chatSyncServiceHandlersE2bConsent").then((module) =>
        module.handleE2bUploadConsentUpdatedImpl(
          payload as Parameters<typeof module.handleE2bUploadConsentUpdatedImpl>[0],
        ),
      );
    });
    webSocketService.on("request_connected_account_permission", (payload) => {
      import("./chatSyncServiceHandlersConnectedAccounts").then((module) =>
        module.handleRequestConnectedAccountPermissionImpl(
          this,
          payload as Parameters<typeof module.handleRequestConnectedAccountPermissionImpl>[1],
        ),
      );
    });
    webSocketService.on("connected_account_action_receipt", (payload) => {
      import("./chatSyncServiceHandlersConnectedAccounts").then((module) =>
        module.handleConnectedAccountActionReceiptImpl(
          this,
          payload as Parameters<typeof module.handleConnectedAccountActionReceiptImpl>[1],
        ),
      );
    });
    webSocketService.on("dismiss_app_settings_memories_dialog", (payload) => {
      import("./chatSyncServiceHandlersAppSettings").then((module) =>
        module.handleDismissAppSettingsMemoriesDialogImpl(
          this,
          payload as Parameters<typeof module.handleDismissAppSettingsMemoriesDialogImpl>[1],
        ),
      );
    });

    // Import and register remaining app settings/memories handlers.
    // These events are not time-critical (they don't arrive immediately after a user message)
    // so registering them inside a dynamic import .then() is safe here.
    import("./appSettingsMemoriesEntryDeleted").then((module) => {
      webSocketService.on("app_settings_memories_entry_deleted", async (payload) => {
        await module.handleAppSettingsMemoriesEntryDeleted(
          payload as Parameters<typeof module.handleAppSettingsMemoriesEntryDeleted>[0],
        );
      });
    });
    import("./chatSyncServiceHandlersAppSettings").then((module) => {
      webSocketService.on("app_settings_memories_sync_ready", (payload) =>
        module.handleAppSettingsMemoriesSyncReadyImpl(
          this,
          payload as Parameters<typeof module.handleAppSettingsMemoriesSyncReadyImpl>[1],
        ),
      );
      webSocketService.on("app_settings_memories_entry_synced", (payload) =>
        module.handleAppSettingsMemoriesEntrySyncedImpl(
          this,
          payload as Parameters<typeof module.handleAppSettingsMemoriesEntrySyncedImpl>[1],
        ),
      );
      webSocketService.on("app_settings_memories_entry_stored", (payload) =>
        module.handleAppSettingsMemoriesEntryStoredImpl(
          this,
          payload as Parameters<typeof module.handleAppSettingsMemoriesEntryStoredImpl>[1],
        ),
      );
      webSocketService.on("system_message_confirmed", (payload) =>
        module.handleSystemMessageConfirmedImpl(
          this,
          payload as Parameters<typeof module.handleSystemMessageConfirmedImpl>[1],
        ),
      );
      // Handle system messages broadcast from other devices (cross-device sync)
      webSocketService.on("new_system_message", (payload) =>
        module.handleNewSystemMessageImpl(
          this,
          payload as Parameters<typeof module.handleNewSystemMessageImpl>[1],
        ),
      );
      // Handle reminder fired events from server (scheduled reminder became due)
      // The server sends plaintext content; this handler encrypts with chat key and persists
      webSocketService.on("reminder_fired", (payload) =>
        module.handleReminderFiredImpl(
          this,
          payload as Parameters<typeof module.handleReminderFiredImpl>[1],
        ),
      );

      // Handle incoming webhook chats — external services POST to
      // /v1/webhooks/incoming, the backend broadcasts a `webhook_chat` WS event
      // with plaintext content, and this handler encrypts with a freshly-
      // generated chat key and persists locally. Mirrors reminder_fired.
      // Implemented in chatSyncServiceHandlersWebhooks.ts to keep webhook code
      // isolated from app-settings/memories handling.
      //
      // Also registers `webhook_chat_approved` / `webhook_chat_rejected` so
      // cross-device approval / rejection clears the pending banner here.
      import("./chatSyncServiceHandlersWebhooks").then((webhooks) => {
        webSocketService.on("webhook_chat", (payload) =>
          webhooks.handleWebhookChatImpl(this, payload),
        );
        webSocketService.on("webhook_chat_approved", (payload) =>
          webhooks.handleWebhookChatApprovedImpl(this, payload),
        );
        webSocketService.on("webhook_chat_rejected", (payload) =>
          webhooks.handleWebhookChatRejectedImpl(this, payload),
        );
      });

      // Handle user_notification events — server-initiated toasts with optional deep-link buttons.
      // Currently emitted by set_reminder_skill when the user has no email notifications active.
      webSocketService.on("user_notification", (payload) =>
        module.handleUserNotificationImpl(
          payload as Parameters<typeof module.handleUserNotificationImpl>[0],
        ),
      );

      // Handle pending AI response events (AI completed while user was offline)
      // Delivered from the pending delivery queue on WebSocket reconnect
      // Contains plaintext AI response; handler encrypts with chat key and persists
      webSocketService.on("pending_ai_response", (payload) =>
        module.handlePendingAIResponseImpl(
          this,
          payload as Parameters<typeof module.handlePendingAIResponseImpl>[1],
        ),
      );
      webSocketService.on("workflow_chat_deliveries_available", (payload) =>
        module.handleWorkflowChatDeliveriesAvailableImpl(
          payload as Parameters<typeof module.handleWorkflowChatDeliveriesAvailableImpl>[0],
        ),
      );
      webSocketService.on("workflow_chat_delivery_claimed", (payload) =>
        module.handleWorkflowChatDeliveryClaimedImpl(
          this,
          payload as Parameters<typeof module.handleWorkflowChatDeliveryClaimedImpl>[1],
        ),
      );
      webSocketService.on("workflow_chat_delivery_persisted", (payload) =>
        module.handleWorkflowChatDeliveryPersistedImpl(
          payload as Parameters<typeof module.handleWorkflowChatDeliveryPersistedImpl>[0],
        ),
      );
      webSocketService.on("workflow_chat_delivery_acknowledged", (payload) =>
        module.handleWorkflowChatDeliveryAcknowledgedImpl(
          payload as Parameters<typeof module.handleWorkflowChatDeliveryAcknowledgedImpl>[0],
        ),
      );
    });

    // Only this live server event authorizes a cancellable countdown. Sync/history
    // embed delivery never populates the transient activation store.
    webSocketService.on("focus_mode_pending", async (payload) => {
      const event = payload as { chat_id: string; focus_id: string; embed_id: string; expires_at: number; activation_policy?: "delayed" | "immediate" | "approval";
        selected_specialist?: { focus_id: string; item_id: string; revision: string; title: string };
        selected_specialists?: Array<{ focus_id: string; item_id: string; revision: string; title: string }> };
      const { pendingFocusActivationStore } = await import("../stores/pendingFocusActivationStore");
      pendingFocusActivationStore.set(event.embed_id, {
        chatId: event.chat_id, focusId: event.focus_id, expiresAt: event.expires_at * 1000,
        activationPolicy: event.activation_policy ?? "delayed",
        selectedSpecialist: event.selected_specialist,
        selectedSpecialists: Array.isArray(event.selected_specialists) && event.selected_specialists.length <= 3
          ? event.selected_specialists : undefined,
      });
    });

    // Handle focus mode activated events (sent after auto-confirm task fires)
    // Updates the local chatMetadataCache so the context menu shows the focus indicator
    // in real-time without requiring a page refresh.
    // IMPORTANT: Registered synchronously (not inside dynamic import .then()) to avoid
    // a race condition where the WebSocket event arrives before the dynamic import resolves.
    webSocketService.on("chat_context_applied", async (payload) => {
      try {
        const { handleChatContextApplied } = await import("./chatSyncServiceHandlersAgentContext");
        await handleChatContextApplied(this, payload as Parameters<typeof handleChatContextApplied>[1]);
      } catch { console.warn("[ChatSyncService] Applied context receipt could not be persisted"); }
    });
    webSocketService.on("project_authoring_available", (payload) =>
      chatUpdateHandlers.handleProjectAuthoringAvailableImpl(this, payload));
    webSocketService.on("focus_phases_updated", async (payload) => {
      try {
        const { handleFocusPhasesUpdated } = await import("./chatSyncServiceHandlersFocusPhases");
        await handleFocusPhasesUpdated(this, payload as Parameters<typeof handleFocusPhasesUpdated>[1]);
      } catch (error) { console.error("[ChatSyncService] Phase update failed:", error); }
    });
    webSocketService.on("focus_mode_activated", async (payload) => {
      try {
        const focusPayload = payload as { chat_id?: string; focus_id?: string; focus_mode_name?: string };
        const chatId = focusPayload.chat_id;
        const focusId = focusPayload.focus_id;
        if (!chatId || !focusId) return;
        await this.applyConfirmedFocusActivation(chatId, focusId, focusPayload.focus_mode_name);
      } catch (e) {
        console.error(
          "[ChatSyncService] Error handling focus_mode_activated:",
          e,
        );
      }
    });

    webSocketService.on("ai_message_ready", (payload) =>
      aiHandlers
        .handleAIMessageReadyImpl(this, payload as AIMessageReadyPayload)
        .catch((e) =>
          console.error(
            "[ChatSyncService] Error in handleAIMessageReadyImpl:",
            e,
          ),
        ),
    );
    webSocketService.on("ai_task_initiated", (payload) =>
      aiHandlers.handleAITaskInitiatedImpl(
        this,
        payload as AITaskInitiatedPayload,
      ),
    );
    webSocketService.on("ai_task_cancel_requested", (payload) =>
      aiHandlers.handleAITaskCancelRequestedImpl(
        this,
        payload as AITaskCancelRequestedPayload,
      ),
    );
    webSocketService.on("ai_response_storage_confirmed", (payload) =>
      aiHandlers.handleAIResponseStorageConfirmedImpl(
        this,
        payload as Parameters<typeof aiHandlers.handleEncryptedMetadataStoredImpl>[1],
      ),
    );
    webSocketService.on("ai_response_storage_failed", (payload) =>
      aiHandlers.handleAIResponseStorageFailedImpl(
        this,
        payload as { chat_id: string; message_id: string; task_id?: string },
      ),
    );
    webSocketService.on("encrypted_metadata_stored", (payload) =>
      aiHandlers.handleEncryptedMetadataStoredImpl(
        this,
        payload as { chat_id: string; message_id: string; task_id?: string },
      ),
    );
    webSocketService.on("post_processing_completed", (payload) =>
      aiHandlers.handlePostProcessingCompletedImpl(
        this,
        payload as {
          chat_id: string;
          task_id: string;
          follow_up_request_suggestions: string[];
          new_chat_request_suggestions: string[];
          chat_summary: string;
          chat_tags: string[];
          harmful_response: number;
          top_recommended_apps_for_user?: string[];
          recommendations?: import("../types/recommendations").ChatRecommendation[];
        },
      ),
    );
    // Chat compression events: triggered when long chat histories are summarized
    webSocketService.on("chat_compression_started", (payload) =>
      aiHandlers.handleChatCompressionStartedImpl(
        this,
        payload as { chat_id: string; task_id: string },
      ),
    );
    webSocketService.on("chat_compression_completed", (payload) =>
      aiHandlers.handleChatCompressionCompletedImpl(
        this,
        payload as {
          chat_id: string;
          task_id: string;
          compressed_message_count?: number;
          summary_token_estimate?: number;
          compressed_up_to_timestamp?: number;
          compressed_up_to_message_id?: string;
          covered_message_ids?: string[] | null;
          summary_message_id?: string;
          summary_content?: string;
          error?: string;
        },
      ),
    );
    webSocketService.on("chat_compression_checkpoint_stored", (payload) =>
      aiHandlers.handleChatCompressionCheckpointStoredImpl(
        this,
        payload as Parameters<typeof aiHandlers.handleChatCompressionCheckpointStoredImpl>[1],
      ),
    );
    webSocketService.on("post_processing_metadata_stored", (payload) =>
      aiHandlers.handlePostProcessingMetadataStoredImpl(
        this,
        payload as Parameters<typeof aiHandlers.handlePostProcessingMetadataStoredImpl>[1],
      ),
    );

    webSocketService.on("message_queued", (payload) =>
      aiHandlers.handleMessageQueuedImpl(
        this,
        payload as aiHandlers.QueuedMessageEvent,
      ),
    );
    webSocketService.on("queued_message_status", (payload) => {
      const detail = payload as aiHandlers.QueuedMessageEvent;
      return aiHandlers.handleQueuedMessageUpdatedImpl(this, {
        chat_id: detail.chat_id, message_id: detail.user_message_id,
        queue_mode: detail.queue_mode, queue_revision: detail.queue_revision,
      });
    });
    webSocketService.on("queued_handoff_paused", (payload) =>
      aiHandlers.handleQueuedHandoffPausedImpl(this, payload as aiHandlers.QueuedHandoffPausedEvent),
    );
    webSocketService.on("queued_message_updated", (payload) =>
      aiHandlers.handleQueuedMessageUpdatedImpl(this, payload as aiHandlers.QueuedMessageUpdatedEvent),
    );
    webSocketService.on("queued_message_revision_rejected", (payload) => {
      this.dispatchEvent(new CustomEvent("queuedMessageRevisionRejected", { detail: payload }));
    });
    webSocketService.on("queued_message_started", (payload) =>
      aiHandlers.handleQueuedMessageStartedImpl(this, payload as Parameters<typeof aiHandlers.handleQueuedMessageStartedImpl>[1]),
    );
    webSocketService.on("queued_message_steered", (payload) =>
      aiHandlers.handleQueuedMessageStartedImpl(this, payload as Parameters<typeof aiHandlers.handleQueuedMessageStartedImpl>[1]),
    );
    webSocketService.on("queued_message_steer_deferred", async (payload) => {
      const detail = payload as aiHandlers.QueuedMessageUpdatedEvent & { reason_code?: string };
      await aiHandlers.handleQueuedMessageUpdatedImpl(this, detail);
      this.dispatchEvent(new CustomEvent("queuedMessageSteerDeferred", { detail }));
    });
    webSocketService.on("queued_messages_snapshot", (payload) =>
      aiHandlers.handleQueuedMessagesSnapshotImpl(this, payload as Parameters<typeof aiHandlers.handleQueuedMessagesSnapshotImpl>[1]),
    );

    // Register skill preview service handlers (async import to avoid circular dependencies)
    import("./skillPreviewService")
      .then(({ skillPreviewService }) => {
        skillPreviewService.registerWebSocketHandlers();
      })
      .catch((err) => {
        console.warn(
          "[ChatSyncService] Failed to register skill preview service handlers:",
          err,
        );
      });

    // GLOBAL CREDITS-DEPLETED NOTIFICATION
    // When any user_credits_updated WebSocket event drops the balance to 0 (and the
    // previous balance was > 0), show a persistent warning notification globally so
    // the user is informed regardless of which page they are on.
    // Settings.svelte and Signup.svelte also listen for this event to update their
    // local credit counters — those remain unchanged. This handler is an additional
    // global listener for the notification only.
    //
    // Pattern: track previous credits in a closure variable; on each event, compare.
    // On first event we learn the current balance but don't know the "previous" value,
    // so we skip the notification to avoid false positives on page load.
    let _prevCredits: number | undefined = undefined;

    webSocketService.on("user_credits_updated", async (payload) => {
      try {
        const creditsPayload = payload as { credits?: number };
        const credits: number =
          typeof creditsPayload.credits === "number" ? creditsPayload.credits : -1;
        if (credits < 0) return; // malformed payload — ignore

        // Update the userProfile store so credit displays stay in sync
        const { updateCredits } = await import("../stores/userProfile");
        updateCredits(credits);

        // Only show the notification when balance transitions from >0 → 0.
        // Skip on first event (_prevCredits is undefined) to avoid false alert on connect.
        if (_prevCredits !== undefined && _prevCredits > 0 && credits === 0) {
          const { settingsDeepLink } =
            await import("../stores/settingsDeepLinkStore");
          const { panelState } = await import("../stores/panelStateStore");

          // Use get() to read the current translated string from the i18n store.
          // This is the standard way to read a Svelte store outside a component.
          const { get } = await import("svelte/store");
          const { text } = await import("../i18n/translations");
          const t = get(text);

          const notifId = notificationStore.addNotificationWithOptions(
            "warning",
            {
              message: t("notifications.credits_depleted.message"),
              actionLabel: t("notifications.credits_depleted.buy_credits"),
              onAction: () => {
                settingsDeepLink.set("billing/buy-credits");
                panelState.openSettings();
                // Dismiss the notification after navigating to buy credits
                notificationStore.removeNotification(notifId);
              },
              duration: 0, // persistent until dismissed
              dismissible: true,
            },
          );

          console.warn(
            "[ChatSyncService] Credits depleted (>0 → 0): showing persistent buy-credits notification",
          );
        }

        _prevCredits = credits;
      } catch (e) {
        console.error(
          "[ChatSyncService] Error handling user_credits_updated:",
          e,
        );
      }
    });

    // FORCE LOGOUT LISTENER
    // When a session is revoked remotely (via Active Sessions settings), the server
    // broadcasts a force_logout event via Redis → WebSocket. This handler triggers
    // the full logout flow on this device, clearing all local state.
    webSocketService.on("force_logout", (payload) => {
      const reason =
        (payload as { reason?: string })?.reason || "session_revoked";
      console.warn(
        `[ChatSyncService] Received force_logout event (reason: ${reason}). Triggering logout.`,
      );
      // Set the forced-logout flag so reconnect logic doesn't fight the logout.
      // Use the canonical setter (includes 30s safety-timeout auto-reset) instead
      // of raw .set(true) so the flag is always cleaned up even if logout fails.
      import("../stores/signupState")
        .then(({ setForcedLogoutInProgress }) => {
          setForcedLogoutInProgress();
        })
        .catch(() => {
          forcedLogoutInProgress.set(true); // Fallback to raw set if import fails
        });
      // Import and call the logout action
      import("../stores/authLoginLogoutActions")
        .then(({ logout }) => {
          logout({
            // Reset the forced-logout flag after server cleanup completes so that
            // a subsequent re-login can call chatDB.init() without hitting the
            // "Database initialization blocked during logout" guard in db.ts.
            afterServerCleanup: async () => {
              const { resetForcedLogoutInProgress } =
                await import("../stores/signupState");
              resetForcedLogoutInProgress();
            },
          }).catch((err) => {
            console.error("[ChatSyncService] Error during forced logout:", err);
            // Also reset the flag on error so the next login isn't blocked
            import("../stores/signupState")
              .then(({ resetForcedLogoutInProgress }) => {
                resetForcedLogoutInProgress();
              })
              .catch(() => {});
          });
        })
        .catch((err) => {
          console.error(
            "[ChatSyncService] Failed to import logout action for force_logout:",
            err,
          );
        });
    });

    // DATA INCONSISTENCY RE-SYNC LISTENER
    // When Phase 2/3 detects that local message count < server message count,
    // a chatDataInconsistency event is dispatched. Without this listener, the
    // fix only takes effect on the next full page reload (messages_v is reset
    // to 0 in IndexedDB, but no immediate re-fetch is triggered).
    // This listener batches affected chat IDs and triggers an immediate
    // requestChatContentBatch via WebSocket to fetch the missing messages.
    this.addEventListener("chatDataInconsistency", ((event: CustomEvent) => {
      const { chatId } = event.detail as {
        chatId: string;
        localCount: number;
        serverCount: number;
        phase: string;
      };
      console.warn(
        `[ChatSyncService] Queuing immediate re-sync for inconsistent chat ${chatId} (from ${event.detail.phase})`,
      );
      this.inconsistentChatIds.add(chatId);

      // Debounce: Phase 2/3 may detect multiple inconsistencies in quick succession
      // as they iterate through chats. Batch them into a single WebSocket request.
      if (this.inconsistencyDebounceTimer) {
        clearTimeout(this.inconsistencyDebounceTimer);
      }
      this.inconsistencyDebounceTimer = setTimeout(() => {
        const chatIds = Array.from(this.inconsistentChatIds);
        this.inconsistentChatIds.clear();
        this.inconsistencyDebounceTimer = null;

        if (chatIds.length > 0) {
          console.warn(
            `[ChatSyncService] Triggering immediate re-sync for ${chatIds.length} inconsistent chat(s): ${chatIds.join(", ")}`,
          );
          this.requestChatContentBatch(chatIds).catch((error) => {
            console.error(
              "[ChatSyncService] Failed to request re-sync for inconsistent chats:",
              error,
            );
          });
        }
      }, this.INCONSISTENCY_DEBOUNCE_MS);
    }) as EventListener);
  }

  // --- Getters/Setters for handlers ---
  public get isSyncing_FOR_HANDLERS_ONLY(): boolean {
    return this.isSyncing;
  }
  public set isSyncing_FOR_HANDLERS_ONLY(value: boolean) {
    this.isSyncing = value;
  }
  public get cachePrimed_FOR_HANDLERS_ONLY(): boolean {
    return this.cachePrimed;
  }
  public set cachePrimed_FOR_HANDLERS_ONLY(value: boolean) {
    this.cachePrimed = value;
    // When cache becomes primed, clear any pending retry polling
    if (value) {
      this.clearCacheStatusRetry();
    }
  }
  public get initialSyncAttempted_FOR_HANDLERS_ONLY(): boolean {
    return this.initialSyncAttempted;
  }
  public set initialSyncAttempted_FOR_HANDLERS_ONLY(value: boolean) {
    this.initialSyncAttempted = value;
  }
  public set cacheStatusServerChatCount_FOR_HANDLERS_ONLY(value: number) {
    if (!Number.isSafeInteger(value) || value < 0) {
      this.resetCacheStatusCountEvidence();
      return;
    }
    this.cacheStatusServerChatCount = value;
    this.hasCurrentConnectionCacheStatusCount = true;
  }

  private resetCacheStatusCountEvidence(): void {
    this.cacheStatusServerChatCount = 0;
    this.hasCurrentConnectionCacheStatusCount = false;
  }
  /** Mark that a full phased sync completed this session. Reconnects will skip re-sync. */
  public markInitialSyncCompleted(): void {
    this.hasCompletedInitialSync = true;
  }
  public get hasCompletedInitialSync_FOR_HANDLERS_ONLY(): boolean {
    return this.hasCompletedInitialSync;
  }
  public get serverChatOrder_FOR_HANDLERS_ONLY(): string[] {
    return this.serverChatOrder;
  }
  public set serverChatOrder_FOR_HANDLERS_ONLY(value: string[]) {
    this.serverChatOrder = value;
  }
  public get webSocketConnected_FOR_SENDERS_ONLY(): boolean {
    return this.webSocketConnected;
  }

  // --- Cache Status Retry ---

  /**
   * Schedule a retry of the cache status request.
   * Called by sync status handlers when primed=false.
   * The backend triggers cache re-warming when it detects primed=false, so we just
   * need to poll until the warming completes and primed becomes true.
   */
  public scheduleCacheStatusRetry_FOR_HANDLERS_ONLY(): void {
    // Don't retry if already primed or max retries reached
    if (this.cachePrimed) {
      this.clearCacheStatusRetry();
      return;
    }

    if (this.cacheStatusRetryCount >= this.CACHE_STATUS_MAX_RETRIES) {
      this.clearCacheStatusRetry();

      if (this.cacheStatusServerChatCount > 0) {
        console.warn(
          `[ChatSyncService] Cache status retry limit reached (${this.CACHE_STATUS_MAX_RETRIES}) ` +
            `but server reports ${this.cacheStatusServerChatCount} chat(s). Keeping sync pending and retrying ` +
            `instead of marking an empty local DB as complete.`,
        );
        this.cacheStatusRetryCount = 0;
        this.scheduleCacheStatusRetry_FOR_HANDLERS_ONLY();
        return;
      }

      console.warn(
        `[ChatSyncService] Cache status retry limit reached (${this.CACHE_STATUS_MAX_RETRIES}) ` +
          `and server reports no chats. Dispatching synthetic sync complete to unblock UI.`,
      );
      this.dispatchSyncTimeoutComplete("timeout");
      return;
    }

    // Don't schedule if one is already pending
    if (this.cacheStatusRetryTimer) return;

    this.cacheStatusRetryCount++;
    console.warn(
      `[ChatSyncService] Scheduling cache status retry ${this.cacheStatusRetryCount}/${this.CACHE_STATUS_MAX_RETRIES} ` +
        `in ${this.CACHE_STATUS_RETRY_INTERVAL_MS}ms`,
    );

    this.cacheStatusRetryTimer = setTimeout(() => {
      this.cacheStatusRetryTimer = null;
      if (this.cachePrimed || !this.webSocketConnected) {
        // Already primed or disconnected — no need to retry
        return;
      }
      this.requestCacheStatus();
    }, this.CACHE_STATUS_RETRY_INTERVAL_MS);
  }

  /**
   * Clear any pending cache status retry timer and reset the counter.
   * Called on disconnect, on successful priming, and when max retries reached.
   */
  private clearCacheStatusRetry(): void {
    if (this.cacheStatusRetryTimer) {
      clearTimeout(this.cacheStatusRetryTimer);
      this.cacheStatusRetryTimer = null;
    }
    this.cacheStatusRetryCount = 0;
  }

  // --- Syncing Message IDs Tracking ---
  public isMessageSyncing(messageId: string): boolean {
    return this.syncingMessageIds.has(messageId);
  }

  public markMessageSyncing(messageId: string): void {
    this.syncingMessageIds.add(messageId);
  }

  public unmarkMessageSyncing(messageId: string): void {
    this.syncingMessageIds.delete(messageId);
  }

  // --- Core Sync Methods ---
  public attemptInitialSync_FOR_HANDLERS_ONLY(immediate_view_chat_id?: string) {
    this.attemptInitialSync(immediate_view_chat_id);
  }

  private attemptInitialSync(immediate_view_chat_id?: string) {
    console.warn("[ChatSyncService] ⚡ attemptInitialSync called:", {
      isSyncing: this.isSyncing,
      initialSyncAttempted: this.initialSyncAttempted,
      webSocketConnected: this.webSocketConnected,
      cachePrimed: this.cachePrimed,
      immediate_view_chat_id,
    });

    if (this.isSyncing || this.initialSyncAttempted) {
      console.warn(
        "[ChatSyncService] ❌ Skipping sync - already in progress or attempted",
      );
      return;
    }

    // CRITICAL: Skip sync when a forced logout or logout is in progress.
    // During forced logout, chatDB.init() is blocked (throws "Database initialization
    // blocked during logout") which causes startPhasedSync() to fail with a confusing
    // "Failed to start chat synchronization" error toast. This is not a real sync failure —
    // it's expected behavior during logout.
    //
    // IMPORTANT: Do NOT dispatch dispatchSyncTimeoutComplete("logout-in-progress") here.
    // Previously we did, which caused an infinite "syncing" spinner: after re-login the flag
    // was still true, the timeout-complete fired once, but nothing ever re-triggered the sync
    // because initialSyncAttempted was never set and no retry was scheduled.
    //
    // Instead, subscribe to forcedLogoutInProgress and retry once it clears. This ensures
    // that after a forced logout + re-login cycle the sync starts automatically.
    if (get(forcedLogoutInProgress) || get(isLoggingOut)) {
      console.warn(
        "[ChatSyncService] ⏳ Sync deferred — logout in progress (forcedLogout:",
        get(forcedLogoutInProgress),
        ", isLoggingOut:",
        get(isLoggingOut),
        "). Will retry when flags clear.",
      );
      // Subscribe to both flags and retry once both are false.
      // Unsubscribe immediately after firing to avoid memory leaks.
      let unsubscribed = false;
      const retry = () => {
        if (unsubscribed) return;
        if (!get(forcedLogoutInProgress) && !get(isLoggingOut)) {
          unsubscribed = true;
          unsubForcedLogout();
          unsubLoggingOut();
          console.warn(
            "[ChatSyncService] 🔄 Logout flags cleared — retrying sync after forced logout.",
          );
          // Small delay to let re-login state (master key, DB init) fully settle
          setTimeout(
            () => this.attemptInitialSync(immediate_view_chat_id),
            500,
          );
        }
      };
      const unsubForcedLogout = forcedLogoutInProgress.subscribe(retry);
      const unsubLoggingOut = isLoggingOut.subscribe(retry);
      return;
    }

    if (this.webSocketConnected && this.cachePrimed) {
      console.warn(
        "[ChatSyncService] ✅ Conditions met, starting phased sync NOW!",
      );
      // Use phased sync instead of old initial_sync for proper Phase 1/2/3 handling
      // This ensures new chat suggestions are synced and last opened chat loads via Phase 1
      this.initialSyncAttempted = true; // Mark as attempted
      this.startPhasedSync();
    } else {
      console.error("[ChatSyncService] ❌ Conditions NOT met for sync:", {
        webSocketConnected: this.webSocketConnected,
        cachePrimed: this.cachePrimed,
        needsWebSocket: !this.webSocketConnected,
        needsCachePrimed: !this.cachePrimed,
      });
    }
  }

  // Removed legacy initial sync. Phased sync is the only sync path.

  public async requestChatContentBatch_FOR_HANDLERS_ONLY(
    chat_ids: string[],
  ): Promise<void> {
    await this.requestChatContentBatch(chat_ids);
  }

  private async requestChatContentBatch(chat_ids: string[]): Promise<boolean> {
    if (chat_ids.length === 0) return true;
    if (!this.webSocketConnected) {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          this.removeEventListener("webSocketConnected", handleConnected);
          resolve();
        }, CHAT_CONTENT_BATCH_WS_READY_TIMEOUT_MS);
        const handleConnected = () => {
          clearTimeout(timeout);
          resolve();
        };
        this.addEventListener("webSocketConnected", handleConnected, { once: true });
      });
    }
    if (!this.webSocketConnected) {
      console.warn(
        "[ChatSyncService] Skipping request_chat_content_batch because WebSocket did not connect in time.",
        { chat_ids },
      );
      return false;
    }
    try {
      const uniqueChatIds = Array.from(new Set(chat_ids));
      for (let offset = 0; offset < uniqueChatIds.length; offset += 5) {
        const payload: RequestChatContentBatchPayload = {
          chat_ids: uniqueChatIds.slice(offset, offset + 5),
        };
        await webSocketService.sendMessage("request_chat_content_batch", payload);
      }
      return true;
    } catch {
      notificationStore.error(
        "Failed to request additional chat messages from server.",
      );
      return false;
    }
  }

  private async requestCacheStatus(): Promise<void> {
    if (!this.webSocketConnected) return;
    try {
      await webSocketService.sendMessage(
        "request_cache_status",
        {} as RequestCacheStatusPayload,
      );
    } catch (error) {
      if (isWebSocketConnectionChanged(error)) {
        // The replacement socket's connect handler requests cache status again.
        console.warn("[ChatSyncService] 'request_cache_status' superseded by a reconnect:", error);
        return;
      }
      console.error(
        "[ChatSyncService] Error sending 'request_cache_status':",
        error,
      );
    }
  }

  // --- AI Info Getters ---
  public observeIndependentReply(view: IndependentReplyView): boolean {
    if (!view.taskId || !view.chatId || !view.userMessageId
      || this.closedIndependentReplyTasks.has(view.taskId) || this.independentReplyViews.has(view.taskId)) {
      return false;
    }
    this.independentReplyViews.set(view.taskId, view);
    return true;
  }

  public getIndependentReplyViews(chatId: string): IndependentReplyView[] {
    return Array.from(this.independentReplyViews.values()).filter((view) => view.chatId === chatId);
  }

  public finishIndependentReply(
    taskId: string, fallback?: IndependentReplyView, expectedChatId?: string,
  ): IndependentReplyView | undefined {
    if (this.closedIndependentReplyTasks.has(taskId)) return;
    const current = this.independentReplyViews.get(taskId);
    const view = current ?? fallback;
    if (!view?.chatId || !view.userMessageId || view.taskId !== taskId
      || (expectedChatId && view.chatId !== expectedChatId)
      || (current && fallback
        && (current.chatId !== fallback.chatId || current.userMessageId !== fallback.userMessageId))) return;
    this.independentReplyViews.delete(taskId);
    this.closedIndependentReplyTasks.add(taskId);
    if (this.closedIndependentReplyTasks.size > 64) {
      const oldestTaskId = this.closedIndependentReplyTasks.values().next().value;
      if (oldestTaskId) this.closedIndependentReplyTasks.delete(oldestTaskId);
    }
    return view;
  }

  public getActiveAITaskIdForChat(chatId: string): string | null {
    return this.activeAITasks.get(chatId)?.taskId || null;
  }

  public getActiveAIUserMessageIdForChat(chatId: string): string | null {
    return this.activeAITasks.get(chatId)?.userMessageId || null;
  }

  public isSubChatProcessing(chatId: string): boolean {
    return this.activeSubChatIds.has(chatId);
  }

  public setSubChatProcessing(chatId: string | null | undefined, isProcessing: boolean): void {
    if (!chatId) return;

    const wasProcessing = this.activeSubChatIds.has(chatId);
    if (isProcessing) {
      this.activeSubChatIds.add(chatId);
    } else {
      this.activeSubChatIds.delete(chatId);
    }

    if (wasProcessing !== isProcessing) {
      subChatActivityIds.set(new Set(this.activeSubChatIds));
      this.dispatchEvent(
        new CustomEvent("subChatProcessingStateChanged", {
          detail: { chatId, isProcessing },
        }),
      );
    }
  }

  // --- Senders (delegating to chatSyncServiceSenders.ts) ---
  public async sendUpdateTitle(chat_id: string, new_title: string) {
    await senders.sendUpdateTitleImpl(this, chat_id, new_title);
  }
  public async sendUpdateSummary(chat_id: string, new_summary: string) {
    await senders.sendUpdateSummaryImpl(this, chat_id, new_summary);
  }
  public async sendUpdateDraft(
    chat_id: string,
    draft_content: string | null,
    draft_preview?: string | null,
    expectedDraftVersion = 0,
    expectedContext?: { teamId: string | null; epoch: number; committed: boolean },
  ) {
    await senders.sendUpdateDraftImpl(
      this,
      chat_id,
      draft_content,
      draft_preview,
      expectedDraftVersion,
      expectedContext,
    );
  }
  public async sendUpdateEncryptedChatKey(
    chat_id: string,
    encrypted_chat_key: string,
  ) {
    await senders.sendUpdateChatKeyImpl(this, chat_id, encrypted_chat_key);
  }
  public async sendDeleteDraft(chat_id: string, expectedDeferredContext?: { teamId: string | null; epoch: number; committed: boolean }) {
    await senders.sendDeleteDraftImpl(this, chat_id, expectedDeferredContext);
  }
  /**
   * Notify the server that an uploaded file was removed from the message draft
   * before sending.  Triggers S3/Directus cleanup and storage counter update.
   * Also broadcasts 'draft_embed_deleted' to other devices so they clean up IndexedDB.
   */
  public async sendDeleteDraftEmbed(embed_id: string, chat_id?: string) {
    await senders.sendDeleteDraftEmbedImpl(this, embed_id, chat_id);
  }

  /**
   * Cancel an in-progress PDF OCR task.
   * Called when the user presses Stop during status='processing'.
   * The server revokes the Celery task, deletes S3 files, and broadcasts
   * draft_embed_deleted to other devices.
   */
  public async sendCancelPdfProcessing(embed_id: string, chat_id?: string) {
    await senders.sendCancelPdfProcessingImpl(this, embed_id, chat_id);
  }
  public async sendDeleteChat(
    chat_id: string,
    embed_ids_to_delete: string[] = [],
  ) {
    await senders.sendDeleteChatImpl(this, chat_id, embed_ids_to_delete);
  }
  public async sendDeleteMessage(
    chat_id: string,
    message_id: string,
    embed_ids_to_delete?: string[],
  ) {
    await senders.sendDeleteMessageImpl(
      this,
      chat_id,
      message_id,
      embed_ids_to_delete,
    );
  }
  public async sendNewMessage(
    message: Message,
    encryptedSuggestionToDelete?: string | null,
    connectedAccountContext?: ConnectedAccountSendContext,
    projectFocusIntent?: ProjectFocusSendIntent,
    newLocalChat?: boolean,
    earlyEmptyConnectedAccounts?: Promise<EarlyEmptyConnectedAccounts>,
  ): Promise<void> {
    const current = this.queuedSnapshotScope(message.chat_id);
    const contentIdentity = () => JSON.stringify([message.role, message.content, message.created_at,
      message.sender_name, message.category]);
    const send = (holdUntil: (completion: Promise<void>, canonicalContent?: string) => void) => this.sendNewMessageCore(
      message, encryptedSuggestionToDelete, connectedAccountContext, projectFocusIntent,
      newLocalChat, earlyEmptyConnectedAccounts, (completion) => holdUntil(completion, contentIdentity()),
    );
    if (!current) return send(() => undefined);
    return this.outboundMessageSends.run(
      JSON.stringify([current.workspace, current.teamId, current.teamEpoch, current.socketEpoch]),
      JSON.stringify([message.chat_id, message.message_id]),
      contentIdentity(),
      send,
    );
  }

  public supportsProjectTurnAdmission(): boolean {
    return this.serverCapabilityGate.supportsProjectActivation();
  }

  public supportsInlineAdmitContext(): boolean {
    return this.serverCapabilityGate.supportsInlineAdmitContext();
  }

  public supportsUnfocusedInlineAdmitContext(): boolean {
    return this.serverCapabilityGate.supportsUnfocusedInlineAdmitContext();
  }

  private async sendNewMessageCore(
    message: Message,
    encryptedSuggestionToDelete?: string | null,
    connectedAccountContext?: ConnectedAccountSendContext,
    projectFocusIntent?: ProjectFocusSendIntent,
    newLocalChat?: boolean,
    earlyEmptyConnectedAccounts?: Promise<EarlyEmptyConnectedAccounts>,
    holdAdmissionUntil?: (completion: Promise<void>) => void,
  ): Promise<void> {
    // Reserve synchronously: connected-account preparation may await before the
    // sender starts, while another local send can already be in progress.
    const turn = reservePersonalChatTurn(message.chat_id, message.message_id);
    const pendingQueuedSnapshot = this.beginQueuedSnapshotSend(message.chat_id);
    let userFrameDispatched = false;
    try {
    recordSendPreparationPhase('connected_context_begin');
    // Ordinary personal text is admitted with one durable frame. Its server
    // context selection performs authoritative discovery after admission, so
    // this client HTTP lookup cannot hold the user's outbound frame.
    const supportsAdmissionNow = () => this.webSocketConnected
      && webSocketService.isConnected()
      && get(authStore).isAuthenticated
      && this.serverCapabilityGate.supportsImmediateChatAdmission();
    const admissionProtocolSupported = supportsAdmissionNow();
    const admissionText = await withoutDesignReference(message.content ?? "");
    const fastPersonalTextCandidate = admissionProtocolSupported
      && !get(activeTeamId) && !connectedAccountContext
      && (!projectFocusIntent || this.supportsProjectTurnAdmission()) && !encryptedSuggestionToDelete
      && typeof message.content === 'string'
      && !admissionText.includes('```')
      && !admissionText.includes('embed_id')
      && !message.content.includes('| ');
    const cachedEmpty = recentEmptyConnectedAccounts
      && Date.now() - recentEmptyConnectedAccounts.checkedAt < EARLY_EMPTY_ACCOUNT_MAX_AGE_MS
      ? recentEmptyConnectedAccounts.result : null;
    const accountScope = {
      scope: getWorkspaceCacheIdentity(), mutationEpoch: getConnectedAccountMutationEpoch(),
      authenticated: get(authStore).isAuthenticated, teamId: get(activeTeamId),
    };
    const early = fastPersonalTextCandidate ? null
      : cachedEmpty && canReuseEarlyEmptyConnectedAccounts(cachedEmpty, accountScope)
      ? cachedEmpty : earlyEmptyConnectedAccounts ? await earlyEmptyConnectedAccounts : null;
    const skipEmptyLookup = canReuseEarlyEmptyConnectedAccounts(early, {
      scope: getWorkspaceCacheIdentity(), mutationEpoch: getConnectedAccountMutationEpoch(),
      authenticated: get(authStore).isAuthenticated, teamId: get(activeTeamId),
    });
    const fastPersonalText = fastPersonalTextCandidate;
    const context = connectedAccountContext != null ? connectedAccountContext
      : fastPersonalText || skipEmptyLookup ? undefined : await this.buildDefaultConnectedAccountSendContext();
    recordSendPreparationPhase('connected_context_ready');
    let preparedConnectedAccountContext: PreparedConnectedAccountSendContext | undefined;
    try {
      preparedConnectedAccountContext = await prepareConnectedAccountSendContext({
        chatId: message.chat_id,
        messageId: message.message_id,
        context,
      });
    } catch (error) {
      console.warn(
        "[ChatSyncService] Connected account token prep failed; sending without connected account context.",
        error,
      );
    }
    const postAdmissionConnectedAccounts = fastPersonalText ? (async () => {
      const firstLookup = earlyEmptyConnectedAccounts ? await earlyEmptyConnectedAccounts : null;
      if (canReuseEarlyEmptyConnectedAccounts(firstLookup, {
        scope: getWorkspaceCacheIdentity(), mutationEpoch: getConnectedAccountMutationEpoch(),
        authenticated: get(authStore).isAuthenticated, teamId: get(activeTeamId),
      })) return undefined;
      // The directory is encrypted at rest. Read and decrypt it on the client
      // after admission, then send only the bounded redacted routing form.
      const rows = await listConnectedAccounts();
      const laterContext = await buildConnectedAccountSendContext({
        rows, appId: 'calendar', defaultAllowedActions: ['read'],
      });
      return prepareConnectedAccountSendContext({
        chatId: message.chat_id, messageId: message.message_id, context: laterContext,
      });
    })() : undefined;
    void postAdmissionConnectedAccounts?.catch(() => undefined);
    await senders.sendNewMessageImpl(
      this,
      message,
      encryptedSuggestionToDelete,
      preparedConnectedAccountContext,
      projectFocusIntent,
      newLocalChat,
      turn,
      () => {
        userFrameDispatched = true;
        recordSendPreparationPhase('user_frame_dispatched');
      },
      fastPersonalText,
      postAdmissionConnectedAccounts,
      supportsAdmissionNow,
      () => supportsAdmissionNow() && this.serverCapabilityGate.supportsSelectionDetailsV2(),
      () => supportsAdmissionNow() && this.serverCapabilityGate.supportsContextFailure(),
      holdAdmissionUntil,
    );
    recordSendPreparationPhase('sender_complete');
    if (!turn.turnId) failPersonalChatTurn(turn, new Error('The encrypted chat turn was not dispatched.'));
    } catch (error) {
      failPersonalChatTurn(turn, error);
      throw error;
    } finally {
      this.finishQueuedSnapshotSend(pendingQueuedSnapshot, userFrameDispatched);
    }
  }

  /** Starts a fresh, per-send empty-list check while local persistence runs. */
  public beginEmptyConnectedAccountLookup(): Promise<EarlyEmptyConnectedAccounts> {
    const scope = getWorkspaceCacheIdentity();
    if (!scope || !get(authStore).isAuthenticated || get(activeTeamId)) return Promise.resolve(null);
    const mutationEpoch = getConnectedAccountMutationEpoch();
    if (recentEmptyConnectedAccounts && Date.now() - recentEmptyConnectedAccounts.checkedAt < EARLY_EMPTY_ACCOUNT_MAX_AGE_MS
      && canReuseEarlyEmptyConnectedAccounts(recentEmptyConnectedAccounts.result, {
        scope, mutationEpoch, authenticated: true, teamId: null,
      })) return Promise.resolve(recentEmptyConnectedAccounts.result);
    if (pendingEmptyConnectedAccounts?.scope === scope && pendingEmptyConnectedAccounts.mutationEpoch === mutationEpoch) {
      return pendingEmptyConnectedAccounts.promise;
    }
    recordSendPreparationPhase('connected_lookup_started');
    const promise = listConnectedAccounts().then((rows) => {
      recordSendPreparationPhase('connected_lookup_ready');
      const result = { scope, mutationEpoch, empty: rows.length === 0 };
      if (result.empty && getWorkspaceCacheIdentity() === scope && getConnectedAccountMutationEpoch() === mutationEpoch) {
        recentEmptyConnectedAccounts = { result, checkedAt: Date.now() };
      }
      return result;
    }).catch(() => {
      recordSendPreparationPhase('connected_lookup_failed');
      return null;
    });
    pendingEmptyConnectedAccounts = { scope, mutationEpoch, promise };
    void promise.finally(() => {
      if (pendingEmptyConnectedAccounts?.promise === promise) pendingEmptyConnectedAccounts = null;
    });
    return promise;
  }

  private async buildDefaultConnectedAccountSendContext(): Promise<ConnectedAccountSendContext | undefined> {
    if (!get(authStore).isAuthenticated) return undefined;
    if (get(activeTeamId)) return undefined;
    try {
      const rows = await listConnectedAccounts();
      return buildConnectedAccountSendContext({
        rows,
        appId: "calendar",
        defaultAllowedActions: ["read"],
      });
    } catch (error) {
      console.warn(
        "[ChatSyncService] Connected account lookup failed; sending without connected account context.",
        error,
      );
      return undefined;
    }
  }
  public async sendCompletedAIResponse(aiMessage: Message): Promise<void> {
    await senders.sendCompletedAIResponseImpl(this, aiMessage);
  }
  public async sendSetActiveChat(chatId: string | null, openedIn?: TeamContextSnapshot): Promise<void> {
    await senders.sendSetActiveChatImpl(this, chatId, openedIn);
  }
  public async sendCancelAiTask(
    taskId: string,
    chatId?: string,
  ): Promise<void> {
    await senders.sendCancelAiTaskImpl(this, taskId, chatId);
  }
  public async sendSubChatConfirmation(
    chatId: string,
    taskId: string,
    action: "approve" | "cancel",
    approveCount?: number,
  ): Promise<void> {
    await senders.sendSubChatConfirmationImpl(this, chatId, taskId, action, approveCount);
  }
  public async sendSubChatStop(chatId: string, taskId?: string): Promise<void> {
    await senders.sendSubChatStopImpl(this, chatId, taskId);
  }
  /**
   * Cancel a specific skill execution without stopping the entire AI response.
   * Use this when you want to skip a long-running skill but continue AI processing.
   *
   * @param skillTaskId - Unique ID for the skill invocation (from embed content)
   * @param embedId - Optional embed ID for logging purposes
   */
  public async sendCancelSkill(
    skillTaskId: string,
    embedId?: string,
  ): Promise<void> {
    await senders.sendCancelSkillImpl(this, skillTaskId, embedId);
  }
  public async sendStoreEmbed(payload: StoreEmbedPayload): Promise<senders.EmbedPersistenceResult> {
    return senders.sendStoreEmbedOperationImpl(this, payload);
  }
  public async sendDeleteNewChatSuggestion(
    encryptedSuggestion: string,
  ): Promise<void> {
    await senders.sendDeleteNewChatSuggestionImpl(this, encryptedSuggestion);
  }

  public async sendDeleteNewChatSuggestionById(
    suggestionId: string,
  ): Promise<void> {
    await senders.sendDeleteNewChatSuggestionByIdImpl(this, suggestionId);
  }
  /**
   * Sends an app settings/memories entry to server for permanent storage in Directus.
   *
   * This is used when creating entries from the Apps settings UI:
   * 1. Client encrypts entry with master key and stores in IndexedDB
   * 2. Client sends encrypted entry to server via this function
   * 3. Server stores encrypted entry in Directus (zero-knowledge)
   * 4. Server broadcasts to other logged-in devices for multi-device sync
   */
  public async sendStoreAppSettingsMemoriesEntry(entry: {
    id: string;
    app_id: string;
    item_key: string;
    item_type: string;
    encrypted_item_json: string;
    encrypted_app_key: string;
    created_at: number;
    updated_at: number;
    item_version: number;
    sequence_number?: number;
  }): Promise<boolean> {
    return await senders.sendStoreAppSettingsMemoriesEntryImpl(this, entry);
  }

  public async sendDeleteAppSettingsMemoriesEntry(entryId: string): Promise<boolean> {
    return await senders.sendDeleteAppSettingsMemoriesEntryImpl(this, entryId);
  }

  public async queueOfflineChange(
    change: Omit<OfflineChange, "change_id">,
  ): Promise<void> {
    // This one is tricky as it's called by senders. For now, keep it public or make senders pass `this` to it.
    // For simplicity, making it public for now.
    await senders.queueOfflineChangeImpl(this, change);
  }
  public async sendOfflineChanges(): Promise<void> {
    await senders.sendOfflineChangesImpl();
  }

  /**
   * Flush pending chat deletions that were queued while offline.
   * Sends a delete_chat WebSocket message for each pending ID,
   * then removes it from the pending queue on success.
   * Called automatically on WebSocket reconnect.
   */
  public async flushPendingChatDeletions(): Promise<void> {
    const { getPendingChatDeletions, removePendingChatDeletion } =
      await import("./pendingChatDeletions");

    const pendingIds = getPendingChatDeletions();
    if (pendingIds.length === 0) return;

    console.warn(
      `[ChatSyncService] Flushing ${pendingIds.length} pending chat deletion(s) to server...`,
    );

    for (const chatId of pendingIds) {
      try {
        await this.sendDeleteChat(chatId);
        removePendingChatDeletion(chatId);
        console.warn(
          `[ChatSyncService] Successfully flushed pending deletion for chat ${chatId}`,
        );
      } catch (error) {
        // If sending still fails (e.g., connection dropped again), leave it in the queue.
        // It will be retried on the next reconnect.
        console.warn(
          `[ChatSyncService] Failed to flush pending deletion for chat ${chatId}, will retry later:`,
          error,
        );
      }
    }
  }

  /**
   * Replay AI responses that were queued when the WebSocket closed mid-stream.
   * Called automatically on WebSocket reconnect, before phased sync, so the
   * server's messages_v is incremented before version comparison happens.
   */
  public async flushPendingAIResponses(): Promise<void> {
    const { getPendingAIResponses, removePendingAIResponse } = await import(
      "./pendingAIResponses"
    );

    const pending = getPendingAIResponses();
    if (pending.length === 0) return;

    console.warn(
      `[ChatSyncService] Flushing ${pending.length} pending AI response(s) to server...`,
    );

    for (const { message_id, chat_id } of pending) {
      try {
        const message = await chatDB.getMessage(message_id);
        if (!message) {
          console.warn(
            `[ChatSyncService] Pending AI response ${message_id} not found in IndexedDB, skipping.`,
          );
          removePendingAIResponse(message_id);
          continue;
        }
        await this.sendCompletedAIResponse(message);
        console.warn(
          `[ChatSyncService] Sent pending AI response ${message_id} for chat ${chat_id}; retaining it until storage confirmation`,
        );
      } catch (error) {
        // Leave in queue — will be retried on the next reconnect.
        console.warn(
          `[ChatSyncService] Failed to flush pending AI response ${message_id}, will retry later:`,
          error,
        );
      }
    }
  }

  // Scroll position and read status sync methods
  public async sendScrollPositionUpdate(
    chat_id: string,
    message_id: string,
  ): Promise<void> {
    await senders.sendScrollPositionUpdateImpl(this, chat_id, message_id);
  }

  public async sendChatReadStatus(
    chat_id: string,
    unread_count: number,
  ): Promise<void> {
    await senders.sendChatReadStatusImpl(this, chat_id, unread_count);
  }

  /**
   * Request additional older chats from the server beyond the initial 100.
   * Used by the "Show more" button in the sidebar for on-demand pagination.
   * These chats are stored in memory only (not IndexedDB) to prevent storage limits.
   */
  public async sendLoadMoreChats(
    offset: number,
    limit: number = 20,
  ): Promise<void> {
    await senders.sendLoadMoreChatsImpl(this, offset, limit);
  }

  /**
   * Sync a locally-created inspiration chat to the server and other devices.
   * Called after handleStartChatFromInspiration creates the chat in IndexedDB.
   */
  public async sendSyncInspirationChat(
    chatId: string,
    messageId: string,
    messageContent: string,
    category: string,
    encryptedTitle: string,
    encryptedCategory: string,
    encryptedContent: string,
    encryptedChatKey: string,
    createdAt: number,
    encryptedFollowUpSuggestions?: string,
    inspirationEmbed?: senders.InspirationEmbedData,
  ): Promise<void> {
    await senders.sendSyncInspirationChatImpl(
      this,
      chatId,
      messageId,
      messageContent,
      category,
      encryptedTitle,
      encryptedCategory,
      encryptedContent,
      encryptedChatKey,
      createdAt,
      encryptedFollowUpSuggestions,
      inspirationEmbed,
    );
  }

  // --- New Phased Sync Methods ---

  /**
   * Start the new 3-phase sync process with version-aware delta checking.
   * Sends client version data to avoid receiving data that's already up-to-date.
   *
   * CRITICAL: This method now includes a timeout mechanism to prevent the UI from
   * being stuck in "Loading chats..." state if the server never sends phased_sync_complete
   * or if events are missed due to timing issues.
   */
  public async startPhasedSync(): Promise<void> {
    const startGeneration = ++this.phasedSyncStartGeneration;
    if (!this.webSocketConnected) {
      console.warn(
        "[ChatSyncService] Cannot start phased sync - WebSocket not connected",
      );
      return;
    }

    // Defense-in-depth: skip sync if logout is in progress (primary guard is in attemptInitialSync)
    if (get(forcedLogoutInProgress) || get(isLoggingOut)) {
      console.warn(
        "[ChatSyncService] Cannot start phased sync - logout in progress",
      );
      this.dispatchSyncTimeoutComplete("logout-in-progress");
      return;
    }

    const context = get(activeTeamContext);
    const workspaceIdentity = getWorkspaceCacheIdentity();
    const socketEpoch = this.socketEpoch;
    const isCurrentAttempt = (): boolean => {
      const current = get(activeTeamContext);
      return this.phasedSyncStartGeneration === startGeneration && socketEpoch === this.socketEpoch &&
        workspaceIdentity === getWorkspaceCacheIdentity() &&
        current.epoch === context.epoch && current.teamId === context.teamId &&
        !get(forcedLogoutInProgress) && !get(isLoggingOut);
    };
    let activityAttempt: number | null = null;
    try {
      const teamId = context.teamId;
      if (teamId) {
        await getTeam(teamId);
        if (!isCurrentAttempt()) return;
      }
      console.warn("[ChatSyncService] 1/4: Starting phased sync...");

      // CRITICAL: Start timeout for sync completion
      // If the server doesn't respond within the timeout, we'll mark sync as complete
      // to prevent the UI from being stuck forever in "Loading chats..." state
      this.startPhasedSyncTimeout();

      // PERF: Use cached version map from loadChatKeysFromDatabase() cursor pass
      // when available, avoiding a redundant full getAllChats() IDB scan.
      const versionMap = getCachedChatVersionMap();
      const useCachedVersions = versionMap.size > 0;

      // CRITICAL: Filter out chats that are pending server deletion.
      const { getPendingChatDeletionsSet } =
        await import("./pendingChatDeletions");
      const pendingDeletions = getPendingChatDeletionsSet();
      if (pendingDeletions.size > 0) {
        console.warn(
          `[ChatSyncService] Phased sync: ${pendingDeletions.size} chat(s) pending server deletion, will be excluded from sync`,
        );
      }

      const client_chat_versions: Record<
        string,
        {
          messages_v: number;
          title_v: number;
          metadata_v?: number;
          draft_v: number;
        }
      > = {};
      const client_chat_ids: string[] = [];

      if (useCachedVersions) {
        // Fast path: use in-memory version map (no IDB read needed)
        for (const [chatId, versions] of Array.from(versionMap.entries())) {
          if (pendingDeletions.has(chatId)) continue;
          if ((versions.team_id ?? null) !== teamId) continue;
          client_chat_ids.push(chatId);
          client_chat_versions[chatId] = versions;
        }
        console.warn(
          `[ChatSyncService] 2/4: Found ${client_chat_ids.length} chats from cached version map (skipped IDB read).`,
        );
      } else {
        // Include all cached IDs for explicit server tombstone reconciliation.
        // Versions and authorization scope are unencrypted header fields.
        const allChats = await chatDB.getAllChats(undefined, { teamId, decrypt: false });
        console.warn(
          `[ChatSyncService] 2/4: Found ${allChats.length} chats locally in IndexedDB (fallback read).`,
        );
        for (const chat of allChats) {
          if (pendingDeletions.has(chat.chat_id)) continue;
          if ((chat.team_id ?? null) !== teamId) continue;
          client_chat_ids.push(chat.chat_id);
          client_chat_versions[chat.chat_id] = {
            messages_v: chat.messages_v || 0,
            title_v: chat.title_v || 0,
            metadata_v: chat.metadata_v,
            draft_v: chat.draft_v || 0,
          };
        }
      }

      // Get client suggestions count
      const clientSuggestions = await chatDB.getAllNewChatSuggestions();
      const client_suggestions_count = clientSuggestions.length;

      // Rust core builds also ask the server about idle local drafts outside
      // the inferred-deletion window (the eligibility rule lives in the core).
      const stale_draft_probe = RUST_SYNC_BUILD
        ? await (await import("./rustCore/sync/rustStaleDraftReconcile")).buildStaleDraftProbe(
            teamId ?? null,
            context.epoch,
            Object.entries(client_chat_versions).map(([chatId, versions]) => [chatId, versions.draft_v]),
            pendingDeletions,
          )
        : undefined;

      // Negotiated Personal startup skips the embed-bearing phase. Keep the
      // legacy dedup inventory unless both connections proved this exact path.
      const previousPersonalSync = this.completedPersonalPhasedSocket;
      const openedConnection = teamId === null &&
        previousPersonalSync !== null && previousPersonalSync.workspace === workspaceIdentity &&
        previousPersonalSync.epoch < socketEpoch &&
        this.serverCapabilityGate.supportsPersonalOpenedChatStartup()
        ? webSocketService.getConnectionForSend()
        : null;
      const client_embed_ids = openedConnection
        ? undefined
        : await (await import("./embedStore")).embedStore.getAllEmbedIds();
      console.warn(
        `[ChatSyncService] 3/4: Phased sync preparing request with client state: ${client_chat_ids.length} chats, ${client_suggestions_count} suggestions, ${client_embed_ids?.length ?? 0} embed IDs`,
      );

      const payload: PhasedSyncRequestPayload = {
        phase: "all",
        client_chat_versions,
        client_chat_ids,
        client_suggestions_count,
        ...(client_embed_ids ? { client_embed_ids } : {}),
        context_epoch: context.epoch,
        ...(teamId ? { team_id: teamId } : {}),
        ...(stale_draft_probe ? { stale_draft_probe } : {}),
      };

      // The context may have changed while IndexedDB was preparing this request.
      // Never show activity for, or send, a request from the old context.
      if (!isCurrentAttempt() || !this.webSocketConnected) return;
      // Slow request preparation may have exhausted the earlier UI watchdog.
      // Give the actual request its own bounded completion window.
      this.startPhasedSyncTimeout();
      activityAttempt = chatSyncActivity.begin(context);
      if (openedConnection) {
        await webSocketService.sendMessage("phased_sync_request", payload, { expectedConnection: openedConnection });
      } else {
        await webSocketService.sendMessage("phased_sync_request", payload);
      }
      console.warn(
        "[ChatSyncService] 4/4: ✅ Successfully sent 'phased_sync_request' to server.",
      );
    } catch (error) {
      // An older attempt may reject after a newer one starts, even in the same
      // Team context. It must not clear the newer watchdog or completion state.
      if (!isCurrentAttempt()) return;
      if (activityAttempt !== null) chatSyncActivity.clearAttempt(activityAttempt);
      console.error(
        "[ChatSyncService] ❌ CRITICAL: Error during startPhasedSync:",
        error,
      );
      // Do not show the toast for known transient DB states that occur during a
      // forced-logout / re-login cycle (e.g. deleteDatabase() onblocked race or
      // the init() guard while forcedLogoutInProgress is still true). These are
      // self-healing and do not represent a real sync failure from the user's POV.
      const errorMsg = (error as Error)?.message ?? "";
      const isExpectedTransientError =
        errorMsg.includes("being deleted") ||
        errorMsg.includes("blocked during logout");
      if (!isExpectedTransientError) {
        notificationStore.error("Failed to start chat synchronization.");
      }
      // Clear timeout on error and dispatch a synthetic complete event to unblock UI
      this.clearPhasedSyncTimeout();
      this.dispatchSyncTimeoutComplete("error");
    }
  }

  /**
   * Start the timeout timer for phased sync.
   * If the server doesn't respond with phased_sync_complete within the timeout,
   * we'll dispatch a synthetic completion event to prevent UI from being stuck.
   */
  private startPhasedSyncTimeout(): void {
    // Clear any existing timeout first
    this.clearPhasedSyncTimeout();

    console.warn(
      `[ChatSyncService] Starting phased sync timeout (${this.PHASED_SYNC_TIMEOUT_MS}ms)`,
    );

    this.phasedSyncTimeout = setTimeout(() => {
      this.phasedSyncTimeout = null;
      chatSyncActivity.clear();

      if (!this.cachePrimed && this.cacheStatusServerChatCount > 0) {
        console.warn(
          `[ChatSyncService] Phased sync timeout reached while server still reports ${this.cacheStatusServerChatCount} chat(s). ` +
            "Keeping sync pending and retrying cache status instead of dispatching synthetic completion.",
        );
        phasedSyncState.markSyncPending();
        this.scheduleCacheStatusRetry_FOR_HANDLERS_ONLY();
        return;
      }

      console.warn(
        `[ChatSyncService] ⚠️ Phased sync timeout reached (${this.PHASED_SYNC_TIMEOUT_MS}ms) - dispatching synthetic completion event`,
      );
      this.syncCompletedViaTimeout = true;
      this.dispatchSyncTimeoutComplete("timeout");
    }, this.PHASED_SYNC_TIMEOUT_MS);
  }

  /**
   * Clear the phased sync timeout.
   * Should be called when sync completes successfully or when disconnecting.
   */
  public clearPhasedSyncTimeout(): void {
    if (this.phasedSyncTimeout) {
      clearTimeout(this.phasedSyncTimeout);
      this.phasedSyncTimeout = null;
      console.warn("[ChatSyncService] Cleared phased sync timeout");
    }
  }

  /**
   * Dispatch a synthetic phasedSyncComplete event when timeout is reached.
   * This ensures the UI doesn't stay stuck in "Loading chats..." state forever.
   *
   * @param reason - The reason for the synthetic completion
   */
  private dispatchSyncTimeoutComplete(
    reason: "timeout" | "error" | "logout-in-progress",
  ): void {
    // The failed send already clears its own attempt. An older async failure
    // must not hide a newer request's activity.
    if (reason !== "error") chatSyncActivity.clear();
    console.warn(
      `[ChatSyncService] Dispatching synthetic phasedSyncComplete event (reason: ${reason})`,
    );

    // CRITICAL: Mark sync completed in the service layer to guarantee the
    // "Syncing..." indicator clears even if Chats.svelte is unmounted or its
    // event listener missed the event. The component handler is idempotent
    // (calling markSyncCompleted twice is harmless).
    phasedSyncState.markSyncCompleted();

    // OPE-216: Also mark initial sync as completed so reconnects skip re-sync.
    // Skip for logout-in-progress — we want a fresh sync after re-login.
    if (reason !== "logout-in-progress") {
      this.hasCompletedInitialSync = true;
    }

    // Dispatch the event so +page.svelte and Chats.svelte can update local UI state
    this.dispatchEvent(
      new CustomEvent("phasedSyncComplete", {
        detail: {
          status: "completed_via_" + reason,
          synthetic: true,
          reason,
        },
      }),
    );
  }

  /**
   * Request current sync status from server
   */
  public async requestSyncStatus(): Promise<void> {
    if (!this.webSocketConnected) return;

    try {
      await webSocketService.sendMessage("sync_status_request", {});
    } catch (error) {
      console.error("[ChatSyncService] Error requesting sync status:", error);
    }
  }

  // NOTE: Phased sync handlers (handlePhase2RecentChats, handlePhase3FullSync, etc.)
  // and storage helpers (storeRecentChats, storeAllChats, etc.) are in chatSyncServiceHandlersPhasedSync.ts

  /**
   * Retry sending messages that are pending (status: 'waiting_for_internet' or 'sending')
   * This is called automatically when WebSocket connection is restored
   * Messages are retried every few seconds until successfully sent or connection is lost again
   */
  private pendingMessageRetryPromise: Promise<void> | null = null;
  private pendingMessageRetryAfterCurrent = false;

  private async retryPendingMessages(afterCurrent = false): Promise<void> {
    if (this.pendingMessageRetryPromise) {
      if (afterCurrent) this.pendingMessageRetryAfterCurrent = true;
      return this.pendingMessageRetryPromise;
    }
    const run = this.retryPendingMessagesCore();
    this.pendingMessageRetryPromise = run;
    try {
      await run;
    } finally {
      this.pendingMessageRetryPromise = null;
      if (this.pendingMessageRetryAfterCurrent) {
        this.pendingMessageRetryAfterCurrent = false;
        queueMicrotask(() => { void this.retryPendingMessages(); });
      }
    }
  }

  private async retryPendingMessagesCore(): Promise<void> {
    if (!this.webSocketConnected) {
      console.warn(
        "[ChatSyncService] Skipping pending message retry - WebSocket not connected",
      );
      return;
    }

    try {
      console.warn(
        "[ChatSyncService] Retrying pending messages after connection restored...",
      );

      const seen = new Set<string>();
      let retried = 0;
      // The numeric journal marker catches a turn that a generic metadata ACK
      // already marked synced. Status indexes cover ordinary offline sends.
      for (const kind of ["pending_turn", "waiting_for_internet", "sending"] as const) {
        let cursor: [number | string, number, string] | null = null;
        while (this.webSocketConnected) {
          const page = await chatDB.getPendingMessageRetryPage(kind, cursor);
          if (page.oversizedCount) {
            console.error(`[ChatSyncService] ${page.oversizedCount} pending encrypted message row(s) exceed the retry admission limit and remain durable.`);
          }
          for (const raw of page.rows) {
            if (raw.role !== "user" || seen.has(raw.message_id)) continue;
            // Voice-call rows have a dedicated ciphertext-only outbox. Sending
            // one through sendNewMessage would start an unrelated AI turn.
            if ((raw as Message & { call_persistence_v1?: unknown }).call_persistence_v1) continue;
            seen.add(raw.message_id);
            if (kind === "pending_turn" &&
                typeof (raw as Message & { pending_encrypted_turn_preflight_v1?: unknown })
                  .pending_encrypted_turn_preflight_v1 !== "string") continue;
            if (kind === "pending_turn" &&
                !["sending", "waiting_for_internet", "synced", "delivered", "processing"].includes(raw.status)) {
              continue;
            }
            const message = await chatDB.decryptPendingMessageRetryRow(raw);
            if (!message) continue; // Keep the durable row for the next key-ready pass.
            try {
              // Patch only status; never re-encrypt the retained ciphertext.
              await chatDB.updateMessageStatus(message.message_id, "sending");
              this.dispatchEvent(new CustomEvent("messageStatusChanged", {
                detail: { chatId: message.chat_id, messageId: message.message_id, status: "sending" },
              }));
              await this.sendNewMessage(message);
              retried++;
            } catch (error) {
              console.error(`[ChatSyncService] Error retrying message ${message.message_id}:`, error);
              try {
                await chatDB.updateMessageStatus(message.message_id, "waiting_for_internet");
                this.dispatchEvent(new CustomEvent("messageStatusChanged", {
                  detail: { chatId: message.chat_id, messageId: message.message_id, status: "waiting_for_internet" },
                }));
              } catch (dbError) {
                console.error("[ChatSyncService] Error updating message status after retry failure:", dbError);
              }
            }
          }
          if (!page.nextCursor) break;
          cursor = page.nextCursor;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
      console.warn(`[ChatSyncService] Completed indexed pending retry for ${retried} message(s)`);
    } catch (error) {
      console.error("[ChatSyncService] Error in retryPendingMessages:", error);
    }
  }

  /**
   * Start periodic retry of pending messages when offline
   * This ensures messages are automatically retried every few seconds
   * until connection is restored or message is successfully sent
   */
  private pendingMessageRetryInterval: NodeJS.Timeout | null = null;
  private readonly PENDING_MESSAGE_RETRY_INTERVAL = 5000; // Retry every 5 seconds

  private startPendingMessageRetry(): void {
    // Clear any existing interval
    if (this.pendingMessageRetryInterval) {
      clearInterval(this.pendingMessageRetryInterval);
    }

    // Only start retry if WebSocket is not connected
    if (this.webSocketConnected) {
      return; // Don't retry if already connected
    }

    // Don't start retry if user is not authenticated — no pending messages possible
    if (!get(authStore).isAuthenticated) {
      return;
    }

    console.warn(
      "[ChatSyncService] Starting periodic retry for pending messages",
    );

    this.pendingMessageRetryInterval = setInterval(async () => {
      // Stop retry if user logged out while interval was running
      if (!get(authStore).isAuthenticated) {
        this.stopPendingMessageRetry();
        return;
      }

      // Check if connection was restored
      if (this.webSocketConnected) {
        // Stop periodic retry and do one final retry
        if (this.pendingMessageRetryInterval) {
          clearInterval(this.pendingMessageRetryInterval);
          this.pendingMessageRetryInterval = null;
        }
        await this.retryPendingMessages();
        return;
      }

      // If still offline, try to retry (will fail but keeps status updated)
      // This is mainly for UI updates - actual sending happens when connection is restored
      try {
        await this.retryPendingMessages();
      } catch (error) {
        // Expected to fail when offline, just log debug
        console.warn(
          "[ChatSyncService] Periodic retry failed (expected when offline):",
          error,
        );
      }
    }, this.PENDING_MESSAGE_RETRY_INTERVAL);
  }

  private stopPendingMessageRetry(): void {
    if (this.pendingMessageRetryInterval) {
      clearInterval(this.pendingMessageRetryInterval);
      this.pendingMessageRetryInterval = null;
      console.warn(
        "[ChatSyncService] Stopped periodic retry for pending messages",
      );
    }
  }
}

export const chatSyncService = new ChatSynchronizationService();

// Dev-only Playwright hook (localhost and *.dev.openmates.org): a spec may
// dispatch only the two events the call sounds listen to, through the real
// service. Production hosts never receive the global.
const E2E_CHAT_SYNC_EVENTS = new Set(["embedUpdated", "focusModeActivated"]);
if (typeof window !== "undefined" && (window.location.hostname === "localhost" ||
    window.location.hostname === "127.0.0.1" || window.location.hostname.endsWith(".dev.openmates.org"))) {
  (window as unknown as { __openmatesE2EChatSyncEvents?: { dispatch: (name: string, detail: unknown) => void } })
    .__openmatesE2EChatSyncEvents = {
      dispatch: (name, detail) => {
        if (!E2E_CHAT_SYNC_EVENTS.has(name)) throw new Error(`E2E chat sync event not allowed: ${name}`);
        chatSyncService.dispatchEvent(new CustomEvent(name, { detail }));
      },
    };
}
