// figma-visual-proof: not-required. Project Focus uses the existing renderer and styles.
import { collectDesignSource, withoutDesignReference } from "./designSourceForTurn";
import { noteLocalSend } from "./eventSounds";
import { prepareSavedPersonalAdmissionHistory, selectPersonalPhasedAdmission } from './savedPersonalAdmissionHistory';
import { withoutPresentationOnlyEvents } from './contextEntryEvents';
import { initialChatHistoryGate } from './initialChatHistoryGate';
import { freshPersonalPrivacyForSend, canReuseEarlyPersonalPrivacyReceipt, filterWithFreshPersonalPrivacy, attachFreshPrivacyReceipt, personalPrivacyMetadataKeys, type PrivacySendReceipt } from "./preparedPrivacyForSend";
import { createVoiceCallSendDiagnostics } from "./voiceCallTurns";
import { collectMemoryCatalogForSend, collectProjectSendContextDetails, observeSelectionDetailsStage, prepareUnfocusedInlineContext, preparedProjectInventoryForDetails, selectionDetailsContext } from "./projectSendContextDetails";
import { attachInlineAdmitDetails, attachUnfocusedInlineContext, watchInlineContextAcks } from "./inlineAdmitDetails";
/**
 * sendersChatMessages.ts — Message sending and encrypted storage operations
 *
 * Contains the most complex sender functions: sending new user messages,
 * completing AI responses, and the dual-phase encrypted storage package.
 * These functions handle the critical-op lock (acquireCriticalOp/releaseCriticalOp)
 * to prevent key cache wipes mid-flight during auth disruptions.
 *
 * Split from chatSyncServiceSenders.ts for maintainability (Phase 04, Plan 01).
 * See docs/architecture/ for the dual-phase encryption architecture.
 */
import { recordSendPreparationPhase, type ChatSynchronizationService } from "./chatSyncService";
import { takePrewarmedReceipt } from "./sendPrivacyPrewarm";
import { getEarlyPersonalTaskPlanContext, reserveFreshProjectRoutingForSend, reservePreparedProjectInventory, takeEarlyProjectPrivacy } from "./earlyProjectRoutingForSend";
import { getAssistantSpeechPreference, hasAssistantSpeechPreferenceIntent, setAssistantSpeechPreference } from "./assistantSpeechPreference";
import { chatDB } from "./db";
import { isIncognitoResend, setMessageStatus } from "./incognitoPending";
import { webSocketService } from "./websocketService";
import { recordMessageDispatchFailure } from "./sendersChatMessagesDispatchFailure";
import { FastAdmissionJournalGate, isRetainedFastAdmissionSnapshot } from "./fastAdmissionJournal";
import { PendingAdmissionCompatibilityError } from "./serverCapabilityGate";
import { retainOrReuseContextPhaseFrameWithSeal, type AdmissionContextPhase, type AdmissionContextIdentity } from "./fastAdmissionPhaseJournal";
import { isSelectionDetailsV2Routing, publishSelectionDetailsPhases, publishContextPreparationFailure, retainFreshRoutingPhase, projectFocusCatalogMetadata } from "./postAdmissionContextPhases";
import { notificationStore } from "../stores/notificationStore";
import { normalizeToUnixSeconds } from "./timestampUtils";
import { chatKeyManager } from "./encryption/ChatKeyManager";
import { encryptWithChatKey, decryptWithChatKey } from "./encryption/MessageEncryptor";
import {
	decryptChatKeyWithMasterKey,
	encryptChatKeyWithMasterKey,
	deriveEmbedKeyFromChatKey,
	encryptWithEmbedKey,
	wrapEmbedKeyWithMasterKey,
	wrapEmbedKeyWithChatKey
} from "./encryption/MetadataEncryptor";
import { getTracer } from './tracing/setup';
import { injectTraceparent } from './tracing/wsSpans';
import { addCandidateKey } from "./db/chatCrudOperations";
import { encryptedChatKeyMatchesRawKey } from "./chatKeyConsistency";
import { ensureChatKeySafeForWrite } from "./chatKeyWriteGuard";
import { promptChatErrorReportConsent } from "./chatErrorReportConsent";
import type { Chat, Message } from "../types/chat";
import { get } from "svelte/store";
import { locale } from "svelte-i18n";
import { authStore } from "../stores/authStore";
import { modelRoutingRestrictionsForTurn, type ModelRoutingRestrictions } from "./modelRoutingRestrictions";
import { initializeServerStatus, serverStatusStore } from "../stores/serverStatusStore";
import type { PreparedConnectedAccountSendContext } from "./connectedAccountTokenBrokerService";
import { assertNoConnectedAccountSecretLeak, prepareConnectedAccountSendContext } from "./connectedAccountTokenBrokerService";
import { buildConnectedAccountSendContext, listConnectedAccounts } from "./connectedAccountStorageService";
import { deriveChatCompletionRecoveryKeypair } from "../utils/chatCompletionRecovery";
import { generateUUID } from "../message_parsing/utils";
import { isTeamAIInvocation } from "./teamService";
import type { EmbedType } from "../message_parsing/types";
import { getApiEndpoint } from "../config/api";
import { addProjectFocusContextAfterActivation } from "./projectContextAfterActivation";
import {
	activateProjectFocusForSend,
	prepareProjectFocusForAdmission,
	isProjectFocusId,
	type ProjectFocusSendIntent,
} from "./projectFocusSendPreflight";
import { deactivateProjectFocus, getActiveProjectFocus, getProjectsMutationVersion, listFreshProjectsForSend, listProjects } from "./projectService";
import { collectProjectFocusRoutingCandidates, type ProjectFocusRoutingCandidate } from "./agenticProjectContextService";
import { collectRelatedTaskSnapshots } from "./relatedTaskContext";
import { collectAcceptedPlanContext } from "./acceptedPlanContext";
import { claimPrewarmedTaskPlanContext } from "./sendTaskPlanPrewarm";
import { stageTeamNotificationPreview } from "./teamNotificationPreview";
import { assertNoOmittedTeamTurns, loadLocalSavedHistoryForSend, loadTeamAIHistory } from "./teamAIHistory";
import { getWorkspaceCacheIdentity } from "./workspaceQueryCache";
import { getActiveTeamContextSnapshot } from "../stores/teamStore";
import { activeChatStore } from "../stores/activeChatStore";
import { ordinaryTeamPreflightStorageKey, retainOrReuseOrdinaryTeamPreflight } from "./ordinaryTeamPreflightRetry";
import { endConflictedTurn, forgetVersionConflict, isVersionConflict, needsServerVersion, serverVersionForRetry } from "./conflictedTurnRetry";
import { PreflightRejectionError, isChatGoneRejection, isPreflightAcknowledgementTimeout, waitForPreflightAcknowledgement, recoverTimedOutAdmission, type AdmittedProjectFocus } from "./preflightAcknowledgement";
import { observePersonalChatCanonicalVersion, awaitPersonalChatPredecessor, bindPersonalChatTurn, failPersonalChatTurn, reservePersonalChatTurn, admitPersonalChatTurn, hasRecoveryBoundPersonalChatMessage, markPersonalChatTurnLegacy, type PersonalChatTurn } from "./personalChatTurnBarrier";
import { isDraftContextDispatchActive, reserveDraftContextDispatch } from "./draftContextDispatchBarrier";
/** Build-time opt-in to the shared Rust core `sendPrep` unit (default off). */
const RUST_SEND_PREP_BUILD: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === "1";
export { isPreflightAcknowledgementTimeout } from "./preflightAcknowledgement";

/**
 * Project Memories of a focus activated by this send's @Project mention: Auto include
 * bodies and the catalog with the Ask first rows. A failed read keeps the earlier
 * (personal-only) context and is logged, like the first collection.
 */
async function addProjectContextAfterActivation(
	chatId: string,
	text: string,
	payload: {
		custom_memory_documents?: Array<Record<string, unknown>>; memory_catalog?: Array<Record<string, unknown>>;
		project_focus_catalog?: Array<Record<string, unknown>>; project_focus_documents?: Array<Record<string, unknown>>;
		project_context_documents?: Array<Record<string, unknown>>;
	},
): Promise<void> {
	// The Project's own Focus modes and reference documents were also collected before the
	// mention activated the Project; without them a stored Focus cannot layer on this turn.
	await addProjectFocusContextAfterActivation(chatId, text, payload);
	let documents: ReadonlyArray<import("../utils/ruleDocuments").CustomRuleDocument>;
	try {
		const { collectCustomRuleDocuments } = await import("./ruleDocumentService");
		documents = await collectCustomRuleDocuments({ chatId });
	} catch (error) {
		console.warn("[ChatSyncService:Senders] Project Memories unavailable after focus activation", error);
		return;
	}
	if (documents.length) payload.custom_memory_documents = documents as unknown as Array<Record<string, unknown>>;
	const catalog = await collectMemoryCatalogForSend(documents);
	if (catalog.length) payload.memory_catalog = catalog;
}

function isReceiptConnectionMismatch(error: unknown): boolean {
  return !!error && typeof error === 'object'
    && (error as { code?: string }).code === 'websocket_receipt_connection_changed';
}


interface SendRouteScope {
	teamId: string | null | undefined;
	messageChatId: string;
	initialActiveChatId: string | null;
	activeChatId: string | null;
	newLocalChat: boolean;
	newChatActivated: boolean;
}

/** Team sends retain the existing route fence; personal sends target their captured chat. */
export function isSendRouteCurrent(scope: SendRouteScope): boolean {
	if (!scope.teamId) return true;
	if (!scope.newLocalChat && scope.initialActiveChatId !== null
		&& scope.initialActiveChatId !== scope.messageChatId) return false;
	return scope.newLocalChat
		? (scope.activeChatId === scope.messageChatId
			|| (!scope.newChatActivated && scope.activeChatId === scope.initialActiveChatId))
		: scope.activeChatId === scope.initialActiveChatId;
}

interface SendContextScope extends Omit<SendRouteScope, "teamId"> {
	capturedWorkspaceIdentity: string | null;
	currentWorkspaceIdentity: string | null;
	authenticated: boolean;
	capturedTeamEpoch: number;
	currentTeamEpoch: number;
	capturedTeamId: string | null;
	chatTeamId: string | null | undefined;
}

/** A context response belongs to the account, Team and message chat captured at send. */
export function isSendContextCurrent(scope: SendContextScope): boolean {
	return scope.capturedWorkspaceIdentity !== null
		&& scope.authenticated
		&& scope.currentWorkspaceIdentity === scope.capturedWorkspaceIdentity
		&& scope.currentTeamEpoch === scope.capturedTeamEpoch
		&& (!scope.chatTeamId || scope.capturedTeamId === scope.chatTeamId)
		&& isSendRouteCurrent({ ...scope, teamId: scope.chatTeamId });
}

const CHAT_RECOVERY_PROTOCOL_VERSION = 1;
const CHAT_RECOVERY_KEY_VERSION = 1;
const SEND_EMBED_LOAD_RETRY_ATTEMPTS = 12;
const SEND_EMBED_LOAD_RETRY_DELAY_MS = 500;
const MESSAGE_EMBED_BUNDLE_FIELD = "pending_encrypted_embed_bundle_v1";
const MESSAGE_TURN_PREFLIGHT_FIELD = "pending_encrypted_turn_preflight_v1";
const DEFINITIVE_TEAM_PREFLIGHT_ERRORS = new Set([
	"immutable_chat_key_mismatch", "message_identity_mismatch", "preflight_mismatch",
	"recovery_key_mismatch", "team_chat_scope_mismatch", "version_conflict"
]);

const teamPreflightConfirmListeners = new Map<string, (payload: unknown) => void>();
const embedBundleConfirmListeners = new Map<string, (payload: unknown) => void>();
const turnPreflightConfirmListeners = new Map<string, {
	confirmed: (payload: unknown) => void; settled: Promise<void>; settle: () => void;
}>();
const fastAdmissionListeners = new Map<string, {
	gate: FastAdmissionJournalGate; confirmed: (payload: unknown) => void; context: (payload: unknown) => void;
	settled: Promise<void>; settle: () => void;
}>();

interface EncryptedEmbedForDirectus {
	embed_id: string;
	encrypted_type: string;
	encrypted_content: string;
	encrypted_text_preview?: string;
	status: string;
	hashed_chat_id: string;
	hashed_message_id: string;
	hashed_user_id: string;
	embed_ids?: string[];
	created_at: number;
	updated_at: number;
	embed_keys?: Array<{
		hashed_embed_id: string;
		key_type: "master" | "chat";
		hashed_chat_id: string | null;
		encrypted_embed_key: string;
		hashed_user_id: string;
		created_at: number;
	}>;
}

type MessageEmbedKeyWrapper = NonNullable<EncryptedEmbedForDirectus["embed_keys"]>[number];

/** A new local encrypted head must remain decryptable after a tab closes. */
export async function persistRetainedMessageEmbedKeys(
	entries: EncryptedEmbedForDirectus[],
	keyStore: {
		storeEmbedKeys(keys: MessageEmbedKeyWrapper[]): Promise<void>;
		getEmbedKeyEntries(hashedEmbedId: string): Promise<MessageEmbedKeyWrapper[]>;
	},
): Promise<void> {
	const wrappers: MessageEmbedKeyWrapper[] = [];
	for (const entry of entries) {
		if (!entry.embed_keys || entry.embed_keys.length !== 2) {
			throw new Error("Retained message embed has no complete local key wrappers.");
		}
		wrappers.push(...entry.embed_keys);
	}
	if (wrappers.length === 0) return;
	await keyStore.storeEmbedKeys(wrappers);
	// A fresh read transaction cannot observe the preceding write until it
	// commits. This fences storeEmbedKeys implementations that resolve on put
	// request success before IndexedDB fires transaction completion.
	for (const hashedEmbedId of new Set(wrappers.map((key) => key.hashed_embed_id))) {
		const durable = await keyStore.getEmbedKeyEntries(hashedEmbedId);
		for (const expected of wrappers.filter((key) => key.hashed_embed_id === hashedEmbedId)) {
			if (!durable.some((actual) => actual.key_type === expected.key_type &&
				actual.hashed_chat_id === expected.hashed_chat_id &&
				actual.hashed_user_id === expected.hashed_user_id &&
				actual.encrypted_embed_key === expected.encrypted_embed_key)) {
				throw new Error("Retained message embed key did not commit locally.");
			}
		}
	}
}

/** Reject a cache-only embed write before the original editor source is replaced. */
export async function verifyRetainedMessageEmbedHeads(
	entries: EncryptedEmbedForDirectus[],
	openTransaction: () => Promise<IDBTransaction> = () => chatDB.getTransaction("embeds", "readonly"),
): Promise<void> {
	if (entries.length === 0) return;
	const transaction = await openTransaction();
	const store = transaction.objectStore("embeds");
	await Promise.all(entries.map((expected) => new Promise<void>((resolve, reject) => {
		const request = store.get(`embed:${expected.embed_id}`);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const row = request.result as Record<string, unknown> | undefined;
			if (row?.embed_id !== expected.embed_id ||
				row.encrypted_content !== expected.encrypted_content ||
				row.encrypted_type !== expected.encrypted_type ||
				row.hashed_chat_id !== expected.hashed_chat_id ||
				row.hashed_user_id !== expected.hashed_user_id) {
				reject(new Error("Retained message embed head did not commit locally."));
				return;
			}
			resolve();
		};
	})));
}

interface MessageEmbedIntent {
	embed_id: string;
	type: string;
	content: string;
	text_preview?: string;
	status?: string;
	embed_ids?: string[];
}

/** A retry of the same editor message must address the same embed head. */
export async function stableMessageEmbedId(
	chatKey: Uint8Array, chatId: string, messageId: string,
	kind: "code" | "sheet", sourceStart: number, source: string,
): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw", new Uint8Array(chatKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
	);
	const bytes = new TextEncoder().encode(JSON.stringify([
		"message-embed-v1", chatId, messageId, kind, sourceStart, source,
	]));
	const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
	const id = digest.slice(0, 16);
	// UUID version 8 denotes a private, deterministic HMAC name mapping.
	id[6] = (id[6] & 0x0f) | 0x80;
	id[8] = (id[8] & 0x3f) | 0x80;
	const hex = Array.from(id, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Bind the encrypted canonical row to the exact content used by inference. */
export function canonicalUserMessageForSend(message: Message, finalContent: string | undefined): Message {
	return { ...message, content: finalContent };
}

/** Keep the optimistic IDB row aligned with the ciphertext committed by preflight. */
export async function reconcileOptimisticUserCiphertext(
	chatId: string,
	messageId: string,
	createdAt: number,
	canonicalCiphertext: string,
	openTransaction: () => Promise<IDBTransaction> = () => chatDB.getTransaction("messages", "readwrite"),
	canonicalPIIMappings?: string | null,
): Promise<void> {
	if (!canonicalCiphertext) throw new Error("Canonical user message ciphertext is missing.");
	const transaction = await openTransaction();
	const store = transaction.objectStore("messages");
	return new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error ?? new Error("Optimistic message reconciliation aborted."));
		transaction.onerror = () => reject(transaction.error ?? new Error("Optimistic message reconciliation failed."));
		const request = store.get(messageId);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const row = request.result as (Message & Record<string, unknown>) | undefined;
			if (!row || row.chat_id !== chatId || row.message_id !== messageId ||
				row.role !== "user" || row.created_at !== createdAt) {
				transaction.abort();
				return;
			}
			if (row.encrypted_content === canonicalCiphertext && canonicalPIIMappings === undefined) return;
			// The row contains ciphertext only. Preserve status and both exact retry
			// journals while replacing the original editor fence with the ref.
			row.encrypted_content = canonicalCiphertext;
			if (canonicalPIIMappings !== undefined) row.encrypted_pii_mappings = canonicalPIIMappings;
			store.put(row);
		};
	});
}

export function nextPersonalUserCreatedAt(
	nowSeconds: number, currentCreatedAt: number, messages: Pick<Message, "message_id" | "created_at" | "status">[],
	currentMessageId: string,
): number {
	if (!Number.isSafeInteger(nowSeconds) || nowSeconds <= 0
		|| !Number.isSafeInteger(currentCreatedAt) || currentCreatedAt <= 0) {
		throw new Error("Personal chat timestamp is invalid.");
	}
	const latestCommitted = messages.reduce((latest, row) =>
		row.message_id !== currentMessageId && row.status === "synced"
			&& Number.isSafeInteger(row.created_at) && row.created_at > 0
			? Math.max(latest, row.created_at) : latest, 0);
	if (latestCommitted >= Number.MAX_SAFE_INTEGER) throw new Error("Personal chat timestamp is exhausted.");
	return Math.max(nowSeconds, currentCreatedAt, latestCommitted + 1);
}

export async function reconcileOptimisticUserCreatedAt(
	chatId: string, messageId: string, priorCreatedAt: number, createdAt: number,
	openTransaction: () => Promise<IDBTransaction> = () => chatDB.getTransaction("messages", "readwrite"),
): Promise<void> {
	if (!Number.isSafeInteger(createdAt) || createdAt <= 0 || createdAt < priorCreatedAt) {
		throw new Error("Personal chat timestamp is invalid.");
	}
	if (createdAt === priorCreatedAt) return;
	const transaction = await openTransaction();
	const store = transaction.objectStore("messages");
	return new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error ?? new Error("Optimistic timestamp update aborted."));
		transaction.onerror = () => reject(transaction.error ?? new Error("Optimistic timestamp update failed."));
		const request = store.get(messageId);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const row = request.result as Message | undefined;
			if (!row || row.chat_id !== chatId || row.message_id !== messageId || row.role !== "user"
				|| row.created_at !== priorCreatedAt || row.status !== "sending") {
				transaction.abort();
				return;
			}
			store.put({ ...row, created_at: createdAt });
		};
	});
}

interface MessageEmbedBundleIdentity {
	accountId: string;
	chatId: string;
	messageId: string;
	chatKey: Uint8Array;
	embeds: MessageEmbedIntent[];
}

function messageEmbedBundleStorageKey(identity: Pick<MessageEmbedBundleIdentity, "accountId" | "chatId" | "messageId">): string {
	return `${identity.accountId}:${identity.chatId}:${identity.messageId}`;
}

async function readPendingMessageJournal(chatId: string, messageId: string, field: string): Promise<string | null> {
	const transaction = await chatDB.getTransaction("messages", "readonly");
	const request = transaction.objectStore("messages").get(messageId);
	const row = await new Promise<Record<string, unknown> | undefined>((resolve, reject) => {
		request.onsuccess = () => resolve(request.result as Record<string, unknown> | undefined);
		request.onerror = () => reject(request.error);
	});
	if (!row || row.chat_id !== chatId) throw new Error("Pending message row is unavailable for durable embed preparation.");
	const saved = row[field];
	if (saved === undefined) return null;
	if (typeof saved !== "string") throw new Error("Pending message embed bundle is invalid.");
	return saved;
}

const readPendingMessageEmbedBundle = (chatId: string, messageId: string) =>
	readPendingMessageJournal(chatId, messageId, MESSAGE_EMBED_BUNDLE_FIELD);

async function commitPendingMessageJournal(chatId: string, messageId: string, field: string, candidate: string): Promise<string> {
	const transaction = await chatDB.getTransaction("messages", "readwrite");
	const store = transaction.objectStore("messages");
	let committed: string | null = null;
	return new Promise<string>((resolve, reject) => {
		transaction.oncomplete = () => {
			if (committed === null) reject(new Error("Pending message embed bundle was not committed."));
			else resolve(committed);
		};
		transaction.onabort = () => reject(transaction.error ?? new Error("Pending message embed bundle transaction aborted."));
		transaction.onerror = () => reject(transaction.error ?? new Error("Pending message embed bundle transaction failed."));
		const request = store.get(messageId);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const row = request.result as Record<string, unknown> | undefined;
			if (!row || row.chat_id !== chatId) {
				transaction.abort();
				return;
			}
			const existing = row[field];
			if (existing !== undefined && typeof existing !== "string") {
				transaction.abort();
				return;
			}
			if (typeof existing === "string") {
				committed = existing;
				if (field === MESSAGE_TURN_PREFLIGHT_FIELD && row.pending_turn_preflight_v1 !== 1) {
					row.pending_turn_preflight_v1 = 1;
					store.put(row);
				}
				return;
			}
			row[field] = candidate;
			if (field === MESSAGE_TURN_PREFLIGHT_FIELD) row.pending_turn_preflight_v1 = 1;
			committed = candidate;
			store.put(row);
		};
	});
}

const commitPendingMessageEmbedBundle = (chatId: string, messageId: string, candidate: string) =>
	commitPendingMessageJournal(chatId, messageId, MESSAGE_EMBED_BUNDLE_FIELD, candidate);

async function clearPendingMessageJournal(chatId: string, messageId: string, field: string): Promise<void> {
	const transaction = await chatDB.getTransaction("messages", "readwrite");
	const store = transaction.objectStore("messages");
	return new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error ?? new Error("Pending message bundle cleanup aborted."));
		transaction.onerror = () => reject(transaction.error ?? new Error("Pending message bundle cleanup failed."));
		const request = store.get(messageId);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const row = request.result as Record<string, unknown> | undefined;
			if (!row || row.chat_id !== chatId || row[field] === undefined) return;
			delete row[field];
			if (field === MESSAGE_TURN_PREFLIGHT_FIELD) delete row.pending_turn_preflight_v1;
			store.put(row);
		};
	});
}

/** Nothing of this turn is kept: the next attempt seals a new frame for the same message id. */
async function clearTurnJournals(chatId: string, messageId: string): Promise<void> {
	await Promise.all([MESSAGE_TURN_PREFLIGHT_FIELD, contextPhaseJournalField("routing"), contextPhaseJournalField("details")]
		.map((field) => clearPendingMessageJournal(chatId, messageId, field)));
}

/** Compare and delete in one transaction, so a newer retry journal survives. */
async function clearPendingMessageJournalIfMatch(
	chatId: string, messageId: string, field: string, expectedSealed: string,
	canDelete: () => boolean,
): Promise<void> {
	const transaction = await chatDB.getTransaction("messages", "readwrite");
	const store = transaction.objectStore("messages");
	return new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onabort = () => reject(transaction.error ?? new Error("Pending context cleanup aborted."));
		transaction.onerror = () => reject(transaction.error ?? new Error("Pending context cleanup failed."));
		const request = store.get(messageId);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => {
			const row = request.result as Record<string, unknown> | undefined;
			if (!canDelete() || !row || row.chat_id !== chatId || row[field] !== expectedSealed) return;
			delete row[field];
			store.put(row);
		};
	});
}

const clearPendingMessageEmbedBundle = (chatId: string, messageId: string) =>
	clearPendingMessageJournal(chatId, messageId, MESSAGE_EMBED_BUNDLE_FIELD);

async function messageEmbedBundleMac(chatKey: Uint8Array, value: unknown): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw", new Uint8Array(chatKey), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
	);
	const signed = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify(value)));
	return Array.from(new Uint8Array(signed), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface DurableTurnPreflightIdentity {
	accountId: string;
	chatId: string;
	messageId: string;
	createdAt: number;
	finalContent: string | undefined;
	chatKey: Uint8Array;
	encryptedChatKey: string;
	recoveryPublicKey: string;
}

interface DurableTurnPreflightStorage {
	read: () => Promise<string | null>;
	commit: (candidate: string) => Promise<string>;
}

/**
 * An uncertain preflight ACK must replay the original turn, user ciphertext,
 * and inference commitment. The whole request is AES-GCM sealed in the local
 * message row because its inference_request may contain authorized plaintext.
 */
export async function retainOrReuseDurableTurnPreflight(
	identity: DurableTurnPreflightIdentity,
	candidate: Record<string, unknown>,
	storage: DurableTurnPreflightStorage,
): Promise<{ payload: Record<string, unknown>; sealed: string }> {
	const intentMac = await messageEmbedBundleMac(identity.chatKey, [
		"turn-preflight-v1", identity.accountId, identity.chatId, identity.messageId,
		identity.createdAt, identity.finalContent, identity.encryptedChatKey,
		identity.recoveryPublicKey,
	]);
	const previous = await storage.read();
	const proposed = previous ?? await encryptWithChatKey(JSON.stringify({
		version: 1, account_id: identity.accountId, chat_id: identity.chatId,
		message_id: identity.messageId, intent_mac: intentMac, payload: candidate,
	}), identity.chatKey);
	// Atomic get/put picks the first journal if another tab wins the race.
	const sealed = await storage.commit(proposed);
	const plaintext = await decryptWithChatKey(sealed, identity.chatKey, {
		chatId: identity.chatId, fieldName: MESSAGE_TURN_PREFLIGHT_FIELD,
	});
	if (!plaintext) throw new Error("Stored turn preflight cannot be decrypted with the current chat key.");
	let snapshot: Record<string, unknown>;
	try { snapshot = JSON.parse(plaintext) as Record<string, unknown>; }
	catch { throw new Error("Stored turn preflight is invalid."); }
	const payload = snapshot.payload as Record<string, unknown> | undefined;
	const userMessage = payload?.encrypted_user_message as Record<string, unknown> | undefined;
	const inference = payload?.inference_request as Record<string, unknown> | undefined;
	const inferenceMessage = inference?.message as Record<string, unknown> | undefined;
	if (snapshot.version !== 1 || snapshot.account_id !== identity.accountId ||
		snapshot.chat_id !== identity.chatId || snapshot.message_id !== identity.messageId ||
		snapshot.intent_mac !== intentMac || !payload ||
		payload.chat_id !== identity.chatId || payload.message_id !== identity.messageId ||
		payload.encrypted_chat_key !== identity.encryptedChatKey ||
		payload.recovery_public_key !== identity.recoveryPublicKey ||
		typeof payload.turn_id !== "string" || !payload.turn_id ||
		typeof payload.expected_messages_v !== "number" ||
		!Number.isSafeInteger(payload.expected_messages_v) ||
		payload.expected_messages_v < 0 ||
		userMessage?.chat_id !== identity.chatId ||
		userMessage?.client_message_id !== identity.messageId ||
		userMessage?.role !== "user" ||
		typeof userMessage.encrypted_content !== "string" || !userMessage.encrypted_content ||
		inference?.chat_id !== identity.chatId ||
		inference?.turn_id !== payload.turn_id ||
		inferenceMessage?.message_id !== identity.messageId) {
		throw new Error("Stored turn preflight changed account, key, scope, content, or ciphertext.");
	}
	return { payload, sealed };
}

/**
 * Keep the exact randomized ciphertext for a same-message retry. The snapshot
 * contains only encrypted embed fields and keyed digests of the plaintext intent.
 */
export async function retainOrReuseEncryptedMessageEmbedBundle(
	identity: MessageEmbedBundleIdentity,
	prepare: () => Promise<EncryptedEmbedForDirectus[]>,
	storage: Pick<Storage, "getItem" | "setItem">,
): Promise<EncryptedEmbedForDirectus[]> {
	const key = messageEmbedBundleStorageKey(identity);
	const intentMac = await messageEmbedBundleMac(identity.chatKey, [
		identity.accountId, identity.chatId, identity.messageId,
		identity.embeds.map(({ embed_id, type, content, text_preview, status, embed_ids }) =>
			[embed_id, type, content, text_preview ?? null, status ?? null, embed_ids ?? null]),
	]);
	const expectedIds = new Set(identity.embeds.map((embed) => embed.embed_id));
	const validEntries = (entries: unknown): entries is EncryptedEmbedForDirectus[] =>
		Array.isArray(entries) && entries.every((entry) =>
			entry && typeof entry === "object" &&
			typeof entry.embed_id === "string" && expectedIds.has(entry.embed_id) &&
			typeof entry.encrypted_content === "string" && !!entry.encrypted_content &&
			typeof entry.encrypted_type === "string" && !!entry.encrypted_type &&
			Array.isArray(entry.embed_keys) && entry.embed_keys.length === 2 &&
			new Set(entry.embed_keys.map((wrapper: { key_type?: string }) => wrapper?.key_type)).size === 2 &&
			entry.embed_keys.every((wrapper: { key_type?: string; encrypted_embed_key?: string }) =>
				(wrapper?.key_type === "master" || wrapper?.key_type === "chat") &&
				typeof wrapper.encrypted_embed_key === "string" && !!wrapper.encrypted_embed_key)
		) && new Set(entries.map((entry) => entry.embed_id)).size === entries.length;
	const savedRaw = storage.getItem(key);
	if (savedRaw !== null) {
		let saved: { version?: number; intent_mac?: string; bundle_mac?: string; encrypted_embeds?: unknown };
		try { saved = JSON.parse(savedRaw) as typeof saved; }
		catch { throw new Error("Stored message embed bundle is invalid."); }
		if (saved.version !== 1 || saved.intent_mac !== intentMac ||
			!validEntries(saved.encrypted_embeds) ||
			saved.bundle_mac !== await messageEmbedBundleMac(identity.chatKey, [intentMac, saved.encrypted_embeds])) {
			throw new Error("Message embed retry changed account, key, scope, content, or ciphertext.");
		}
		return saved.encrypted_embeds;
	}
	const entries = await prepare();
	if (!validEntries(entries)) throw new Error("Message embed bundle preparation was incomplete.");
	storage.setItem(key, JSON.stringify({
		version: 1, intent_mac: intentMac,
		bundle_mac: await messageEmbedBundleMac(identity.chatKey, [intentMac, entries]),
		encrypted_embeds: entries,
	}));
	return entries;
}

export function selectRequiredMessageEmbedEntries(
	embeds: MessageEmbedIntent[],
	encryptedEmbeds: EncryptedEmbedForDirectus[],
	canonicalIds: ReadonlySet<string>,
): EncryptedEmbedForDirectus[] {
	const entries = new Map(encryptedEmbeds.map((entry) => [entry.embed_id, entry]));
	const required: EncryptedEmbedForDirectus[] = [];
	for (const embedId of new Set(embeds.map((embed) => embed.embed_id))) {
		const entry = entries.get(embedId);
		// A same-message retry must keep the original preflight bundle even when
		// its first attempt already persisted the canonical head.
		if (entry) required.push(entry);
		else if (!canonicalIds.has(embedId)) {
			throw new Error(`Message embed ${embedId} has no canonical head or retained encrypted bundle.`);
		}
	}
	return required;
}

export function watchMessageEmbedBundleConfirmation(
	identity: MessageEmbedBundleIdentity, committedMessagesVersion: number,
	clearJournal: () => Promise<void> = () =>
		clearPendingMessageEmbedBundle(identity.chatId, identity.messageId),
): void {
	const key = messageEmbedBundleStorageKey(identity);
	const { chatId, messageId } = identity;
	if (embedBundleConfirmListeners.has(key)) return;
	const confirmed = (payload: unknown) => {
		const value = payload as { chat_id?: string; message_id?: string; new_messages_v?: number };
		if (value?.chat_id !== chatId || value.message_id !== messageId ||
			value.new_messages_v !== committedMessagesVersion) return;
		void clearJournal().catch((error) =>
			console.warn("[ChatSyncService:Senders] Could not clear confirmed embed bundle", error));
		webSocketService.off("chat_message_confirmed", confirmed);
		embedBundleConfirmListeners.delete(key);
	};
	embedBundleConfirmListeners.set(key, confirmed);
	webSocketService.on("chat_message_confirmed", confirmed);
}

export function watchDurableTurnPreflightConfirmation(
	chatId: string, messageId: string, committedMessagesVersion: number,
	clearJournal: () => Promise<void> = () =>
		clearPendingMessageJournal(chatId, messageId, MESSAGE_TURN_PREFLIGHT_FIELD),
): Promise<void> {
	const key = `${chatId}:${messageId}`;
	const existing = turnPreflightConfirmListeners.get(key);
	if (existing) return existing.settled;
	let settle!: () => void;
	const settled = new Promise<void>(resolve => { settle = resolve; });
	const confirmed = (payload: unknown) => {
		const value = payload as { chat_id?: string; message_id?: string; new_messages_v?: number };
		// Legacy metadata ACKs can name this user row before the durable turn is
		// admitted. The versioned message_received ACK follows enqueue_chat_turn.
		if (value?.chat_id !== chatId || value.message_id !== messageId ||
			value.new_messages_v !== committedMessagesVersion) return;
		webSocketService.off("chat_message_confirmed", confirmed);
		// Keep same-socket ownership until recovery can no longer see a journal.
		void clearJournal().catch((error) =>
			console.warn("[ChatSyncService:Senders] Could not clear confirmed turn preflight", error))
			.finally(() => {
				if (turnPreflightConfirmListeners.get(key)?.confirmed === confirmed) turnPreflightConfirmListeners.delete(key);
				settle();
			});
	};
	turnPreflightConfirmListeners.set(key, { confirmed, settled, settle });
	webSocketService.on("chat_message_confirmed", confirmed);
	return settled;
}

export function watchFastAdmissionCompletion(input: {
	chatId: string; messageId: string; turnId: string; requestId: string;
	committedMessagesVersion: number;
	onContextRejected?: () => void;
	onJournalFailure?: () => void;
	clearJournals?: () => Promise<void>;
}): { isCurrentAttempt: () => boolean; settled: Promise<void>; cancel: () => void } {
	const key = `${input.chatId}:${input.messageId}`;
	// A replacement connection may replay the retained journal. Settle the old
	// local reservation, while preserving its accepted protocol phases.
	const existing = fastAdmissionListeners.get(key);
	existing?.settle();
	const gate = existing?.gate ?? new FastAdmissionJournalGate(input);
	const isCurrentAttempt = gate.beginAttempt(input.onContextRejected);
	let settle!: () => void;
	const settled = new Promise<void>((resolve) => { settle = resolve; });
	const cancel = () => {
		const listeners = fastAdmissionListeners.get(key);
		if (listeners?.settled !== settled) return;
		webSocketService.off("chat_message_confirmed", listeners.confirmed);
		webSocketService.off("chat_turn_context_ack", listeners.context);
		fastAdmissionListeners.delete(key);
		settle();
	};
	if (existing) {
		webSocketService.off("chat_message_confirmed", existing.confirmed);
		webSocketService.off("chat_turn_context_ack", existing.context);
	}
	let finalizing = false;
	const complete = () => {
		if (!gate.complete || finalizing) return;
		finalizing = true;
		const listeners = fastAdmissionListeners.get(key);
		if (!listeners) return;
		webSocketService.off("chat_message_confirmed", listeners.confirmed);
		webSocketService.off("chat_turn_context_ack", listeners.context);
		const clearJournals = input.clearJournals ?? (async () => {
			await Promise.all([
				clearPendingMessageJournal(input.chatId, input.messageId, MESSAGE_TURN_PREFLIGHT_FIELD),
				clearPendingMessageJournal(input.chatId, input.messageId, contextPhaseJournalField("routing")),
				clearPendingMessageJournal(input.chatId, input.messageId, contextPhaseJournalField("details")),
			]);
		});
		void clearJournals().then(() => {
			// The indexed recovery scan must no longer see a journal before a
			// same-connection reservation can be released.
			if (fastAdmissionListeners.get(key) === listeners) fastAdmissionListeners.delete(key);
			listeners.settle();
			return import("./sendersSync").then(({ sendOfflineChangesImpl }) => sendOfflineChangesImpl());
		}).catch((error) => {
			console.warn("[ChatSyncService:Senders] Could not finalize completed admission replay", error);
			if (fastAdmissionListeners.get(key) !== listeners) return;
			cancel();
			input.onJournalFailure?.();
		});
	};
	const confirmed = (payload: unknown) => { gate.acceptConfirmation(payload); complete(); };
	const context = (payload: unknown) => {
		if (gate.rejectContextAck(payload)) {
			const listeners = fastAdmissionListeners.get(key);
			if (listeners) {
				webSocketService.off("chat_message_confirmed", listeners.confirmed);
				webSocketService.off("chat_turn_context_ack", listeners.context);
				fastAdmissionListeners.delete(key);
				listeners.settle();
			}
			return;
		}
		gate.acceptContextAck(payload);
		complete();
	};
	fastAdmissionListeners.set(key, { gate, confirmed, context, settled, settle });
	webSocketService.on("chat_message_confirmed", confirmed);
	webSocketService.on("chat_turn_context_ack", context);
	return { isCurrentAttempt, settled, cancel };
}

if (typeof window !== "undefined") {
	window.addEventListener("userLoggingOut", () => {
		// The account logout path deletes chatDB, including pending message rows.
		for (const [key, listener] of embedBundleConfirmListeners) {
			webSocketService.off("chat_message_confirmed", listener);
			embedBundleConfirmListeners.delete(key);
		}
		for (const [key, listener] of turnPreflightConfirmListeners) {
			webSocketService.off("chat_message_confirmed", listener.confirmed);
			turnPreflightConfirmListeners.delete(key);
			listener.settle();
		}
		for (const [key, listeners] of fastAdmissionListeners) {
			webSocketService.off("chat_message_confirmed", listeners.confirmed);
			webSocketService.off("chat_turn_context_ack", listeners.context);
			fastAdmissionListeners.delete(key);
			listeners.settle();
		}
	});
}
function watchOrdinaryTeamConfirmation(chatId: string, messageId: string): void {
	const key = ordinaryTeamPreflightStorageKey(chatId, messageId);
	if (teamPreflightConfirmListeners.has(key)) return;
	const confirmed = (payload: unknown) => {
		const value = payload as { chat_id?: string; message_id?: string };
		if (value?.chat_id !== chatId || value.message_id !== messageId) return;
		try { sessionStorage.removeItem(key); }
		finally {
			webSocketService.off("chat_message_confirmed", confirmed);
			teamPreflightConfirmListeners.delete(key);
		}
	};
	teamPreflightConfirmListeners.set(key, confirmed);
	webSocketService.on("chat_message_confirmed", confirmed);
}

function forgetOrdinaryTeamPreflight(chatId: string, messageId: string): void {
	const key = ordinaryTeamPreflightStorageKey(chatId, messageId);
	sessionStorage.removeItem(key);
	const listener = teamPreflightConfirmListeners.get(key);
	if (listener) webSocketService.off("chat_message_confirmed", listener);
	teamPreflightConfirmListeners.delete(key);
}

function recordPreflightDebugStep(step: string, details: Record<string, unknown> = {}): void {
	const debugWindow = window as Window & {
		__openmatesLastPreflightDebug?: Record<string, unknown>;
	};
	debugWindow.__openmatesLastPreflightDebug = {
		step,
		details,
		timestamp: new Date().toISOString()
	};
}

// The acknowledged protocol does not echo turn_id. Keep one preflight in flight
// per browser service so the one-shot acknowledgement is unambiguously bound to
// the request that opened its waiter.
let preflightTail: Promise<void> = Promise.resolve();

export function requireEmbedOwnerId(
	chatUserId: string | null | undefined,
	profileUserId: string | null | undefined
): string {
	const userId = chatUserId || profileUserId;
	if (!userId) throw new Error("Cannot persist message embeds without an authenticated owner ID");
	return userId;
}

async function runSerializedPreflight<T>(operation: () => Promise<T>): Promise<T> {
	const previous = preflightTail.catch(() => undefined);
	let release: () => void = () => undefined;
	preflightTail = new Promise<void>((resolve) => {
		release = resolve;
	});
	await previous;
	try {
		return await operation();
	} finally {
		release();
	}
}

function encodeBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function abortUnsafeKeyMismatch(
	chatId: string,
	encryptedChatKey: string,
	reason: string
): Promise<void> {
	addCandidateKey(chatDB, chatId, encryptedChatKey).catch(() => {});
	console.error(
		`[ChatSyncService:Senders] ❌ UNSAFE KEY MISMATCH for ${chatId}: ${reason}. ` +
			`Aborting send instead of uploading content encrypted with one key and encrypted_chat_key from another.`
	);
	notificationStore.error(
		"We could not safely send this message because this chat has conflicting encryption keys. Please reload and try again."
	);
}

export function shouldSkipClientCodeBlockExtraction(language: string, content: string): boolean {
	const normalizedLanguage = language.trim().toLowerCase();
	if (normalizedLanguage === "interactive_question" || normalizedLanguage === "interactive_response") {
		return true;
	}
	if (normalizedLanguage === "json" || normalizedLanguage === "json_embed") {
		try {
			const jsonData = JSON.parse(content.trim());
			return "embed_id" in jsonData || "embed_ids" in jsonData;
		} catch {
			return false;
		}
	}
	return false;
}

// Keep completed Personal receipts current when another device commits a turn.
// These are authenticated server version frames, never optimistic local writes.
webSocketService.addEventListener("message", (event) => {
  const frame = (event as CustomEvent).detail;
  if (!["new_chat_message", "chat_message_added", "chat_message_confirmed", "message_deleted",
    "call_message_confirmed", "call_message_changed", "system_message_confirmed", "local_agent_message_confirmed",
    // Queueing, editing and steering a queued follow-up advance messages_v without a new row.
    "message_queued", "queued_message_status", "queued_message_updated"].includes(frame?.type)) return;
  const payload = frame.payload;
  // Call and system receipts must include a server-issued chat version; a
  // call's per-message `revision` is not a substitute for messages_v.
  const directVersionReceipt = frame.type === "call_message_confirmed" || frame.type === "call_message_changed"
    || frame.type === "system_message_confirmed" || frame.type === "local_agent_message_confirmed";
  const version = directVersionReceipt ? payload?.messages_v
    : payload?.versions?.messages_v ?? payload?.new_messages_v ?? payload?.messages_v;
  if (typeof payload?.chat_id === "string" && Number.isSafeInteger(version) && version >= 0) {
    observePersonalChatCanonicalVersion(payload.chat_id, version);
  }
});

export function preflightExpectedMessagesVersion(localMessagesVersion: number | undefined): number {
	return Math.max(0, (localMessagesVersion ?? 1) - 1);
}

export function shouldIncludePreflightChatMetadata(
	localMessagesVersion: number | undefined,
	chatVisibility?: string,
	canonicalPredecessorVersion: number | null = null,
): boolean {
	// Direct chats already have immutable metadata and participant envelopes from
	// their creation endpoint, even before either participant sends a message.
	// A predecessor receipt proves whether immutable metadata already exists,
	// even when the optimistic local message counter has fallen behind.
	return chatVisibility !== "direct" && (canonicalPredecessorVersion !== null
		? canonicalPredecessorVersion === 0 : (localMessagesVersion ?? 1) <= 1);
}

export async function resolveHistoryCategoryForInference(
	message: Message,
	isIncognito: boolean,
	decryptCategory?: (encryptedCategory: string) => Promise<string | null>
): Promise<string | undefined> {
	if (message.role !== "assistant") return undefined;
	if (typeof message.category === "string" && message.category.length > 0) {
		return message.category;
	}
	if (isIncognito || !message.encrypted_category || !decryptCategory) return undefined;

	try {
		return (await decryptCategory(message.encrypted_category)) || undefined;
	} catch {
		return undefined;
	}
}

export function buildTeamMessageTransport(params: {
	message: Message;
	content: string;
	invokeAI?: boolean;
	encryptedContent: string;
	encryptedSenderName?: string;
	encryptedPIIMappings?: string | null;
	history: Message[];
}): {
	message: {
		message_id: string;
		role: string;
		encrypted_content: string;
		encrypted_pii_mappings?: string;
		encrypted_sender_name?: string;
		team_member_mentions: string[];
		created_at: number;
	};
	teamAIInvocation?: {
		history: Array<{
			role: Message["role"];
			content: string;
			sender_name: string;
			created_at: number;
		}>;
	};
} {
	const messageEnvelope = {
		message_id: params.message.message_id,
		role: params.message.role,
		encrypted_content: params.encryptedContent,
		// Chat-key ciphertext: lets the other participants restore names in the live relay.
		...(params.encryptedPIIMappings ? { encrypted_pii_mappings: params.encryptedPIIMappings } : {}),
		encrypted_sender_name: params.encryptedSenderName,
		team_member_mentions: [],
		created_at: params.message.created_at
	};
	if (!(params.invokeAI ?? isTeamAIInvocation(params.content))) {
		return { message: messageEnvelope };
	}
	const history = params.history
		.filter((historyMessage) => historyMessage.message_id !== params.message.message_id)
		.map((historyMessage) => ({
			role: historyMessage.role,
			content: historyMessage.content ?? "",
			sender_name: historyMessage.sender_name ?? historyMessage.role,
			created_at: historyMessage.created_at
		}));
	history.push({
		role: params.message.role,
		content: params.content,
		sender_name: params.message.sender_name ?? "User",
		created_at: params.message.created_at
	});
	return {
		message: messageEnvelope,
		teamAIInvocation: { history }
	};
}

export function applyTeamPreflightScope(
	preflightPayload: Record<string, unknown>,
	teamId?: string | null,
): void {
	if (teamId) preflightPayload.team_id = teamId;
}

async function updateMessageStatusForSendRetry(
	serviceInstance: ChatSynchronizationService,
	message: Message,
	status: Message["status"]
): Promise<void> {
	await setMessageStatus(message, status);
	serviceInstance.dispatchEvent(
		new CustomEvent("messageStatusChanged", {
			detail: { chatId: message.chat_id, messageId: message.message_id, status }
		})
	);
}

async function blockSendWithoutConfiguredAiModels(
	serviceInstance: ChatSynchronizationService,
	message: Message,
): Promise<boolean> {
	let serverStatusState = get(serverStatusStore);
	if (!serverStatusState.initialized && !serverStatusState.loading) {
		await initializeServerStatus();
		serverStatusState = get(serverStatusStore);
	}
	if (serverStatusState.status?.is_self_hosted !== true || serverStatusState.status.ai_models_configured !== false) {
		return false;
	}
	notificationStore.error(
		"Server setup incomplete. AI models not set up. To add a key, run this on the server: openmates server ai key openrouter"
	);
	if (message.status === "sending") {
		await setMessageStatus(message, "failed");
		serviceInstance.dispatchEvent(
			new CustomEvent("messageStatusChanged", {
				detail: { chatId: message.chat_id, messageId: message.message_id, status: "failed" }
			})
		);
	}
	return true;
}

const contextPhaseJournalField = (phase: AdmissionContextPhase) =>
	`pending_encrypted_turn_context_${phase}_v1`;

/** Seal each exact phase before network delivery; a duplicate retry must be byte-equivalent. */
async function retainContextPhaseFrameWithSeal(
	message: Message, chatKey: Uint8Array, identity: AdmissionContextIdentity,
	phase: AdmissionContextPhase, proposed?: Record<string, unknown>,
): Promise<{ frame: Record<string, unknown>; sealed: string; created: boolean } | null> {
	const field = contextPhaseJournalField(phase);
	return retainOrReuseContextPhaseFrameWithSeal({
		identity, phase, proposed,
		read: () => readPendingMessageJournal(message.chat_id, message.message_id, field),
		commit: (sealed) => commitPendingMessageJournal(message.chat_id, message.message_id, field, sealed),
		seal: (frame) => encryptWithChatKey(JSON.stringify(frame), chatKey),
		open: (sealed) => decryptWithChatKey(sealed, chatKey, {
			chatId: message.chat_id, fieldName: field,
		}),
	});
}

async function retainContextPhaseFrame(
	message: Message, chatKey: Uint8Array, identity: AdmissionContextIdentity,
	phase: AdmissionContextPhase, proposed?: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
	return (await retainContextPhaseFrameWithSeal(message, chatKey, identity, phase, proposed))?.frame ?? null;
}

async function publishPostAdmissionContext(input: {
	message: Message;
	chat: Chat;
	admission: Record<string, unknown>;
	postAdmissionConnectedAccounts?: Promise<PreparedConnectedAccountSendContext | undefined>;
	consumeEarlyProjects?: (() => Promise<Awaited<ReturnType<typeof listFreshProjectsForSend>>> | null) | null;
	consumePreparedInventory?: ReturnType<typeof reservePreparedProjectInventory>;
	admittedProjectFocus?: AdmittedProjectFocus | null;
	skipProjectDiscovery: boolean;
	supportsSelectionDetailsV2Now: () => boolean;
	contextRejected?: () => boolean;
	/** Phases the server already stored from the admit frame's inline context; never sent again. */
	inlineStored?: ReadonlySet<string>;
}): Promise<void> {
	const { message, chat, admission, postAdmissionConnectedAccounts, supportsSelectionDetailsV2Now } = input;
	const request = admission.inference_request as Record<string, unknown>;
	const requestId = request.client_context_request_id;
	if (typeof requestId !== "string" || !requestId) throw new Error("Admitted turn has no client context request ID.");
	const workspace = getWorkspaceCacheIdentity();
	const team = getActiveTeamContextSnapshot();
	const isCurrent = () => workspace !== null && getWorkspaceCacheIdentity() === workspace
		&& !input.contextRejected?.()
		&& get(authStore).isAuthenticated
		&& getActiveTeamContextSnapshot().epoch === team.epoch
		&& !team.teamId && !chat.team_id;
	if (!isCurrent()) return;
	const chatKey = chatKeyManager.getKeySync(message.chat_id) || await chatKeyManager.getKey(message.chat_id);
	if (!isCurrent()) return;
	if (!chatKey) throw new Error("Admitted turn has no local chat key for context replay.");
	const identity = {
		chat_id: message.chat_id,
		turn_id: admission.turn_id,
		message_id: message.message_id,
		request_id: requestId,
	};
	const accounts = postAdmissionConnectedAccounts ?? Promise.resolve(undefined);
	let routingFrame = await retainContextPhaseFrame(message, chatKey, identity, "routing");
	if (!isCurrent()) return;
	const useSelectionDetailsV2 = routingFrame
		? isSelectionDetailsV2Routing(routingFrame)
		: supportsSelectionDetailsV2Now();
	if (useSelectionDetailsV2) {
		if (!supportsSelectionDetailsV2Now()) throw new PendingAdmissionCompatibilityError();
		const isV2Current = () => isCurrent() && supportsSelectionDetailsV2Now();
		// Start slower metadata collection before awaiting Projects. Its rejection
		// is observed until details awaits it, so a failed collector cannot turn
		// into a falsely confirmed empty catalog.
		const collectSelectionDetails = () => Promise.all([
			collectRelatedTaskSnapshots(null, message.chat_id),
			collectAcceptedPlanContext({ chatId: message.chat_id, teamId: null }),
			accounts,
		]);
		let selectionDetails = routingFrame ? null : collectSelectionDetails();
		void selectionDetails?.catch(() => undefined);
		// Routing must distinguish a confirmed empty Project list from a stale
		// cached list whose background refresh failed.
		// This exact optimistic message may already have a fresh, owner-scoped read
		// from click time. A missing handoff still starts a new request now.
		const projects = routingFrame || input.skipProjectDiscovery ? null : (
			input.consumeEarlyProjects?.()
			?? listFreshProjectsForSend()
		);
		void projects?.catch(() => undefined);
		const preparedInventory = preparedProjectInventoryForDetails(
			message.chat_id, input.admittedProjectFocus, input.consumePreparedInventory, recordSendPreparationPhase,
		);
		const collectProjectDetails = () => collectProjectSendContextDetails(
			message.chat_id, message.content ?? "", isV2Current, preparedInventory, recordSendPreparationPhase,
		);
		let projectDetails = !routingFrame && input.admittedProjectFocus ? collectProjectDetails() : null;
		void projectDetails?.catch(() => undefined);
		let routingMutationVersion: number | null = null;
		let routingSealedByThisAttempt: string | null = null;
		let routingDispatchAttempted = false;
		const mayDiscardStaleRouting = () => isCurrent() && !routingDispatchAttempted
			&& routingMutationVersion !== null && getProjectsMutationVersion() !== routingMutationVersion;
		const discardUnsentRouting = async () => {
			if (!routingSealedByThisAttempt || !mayDiscardStaleRouting()) return;
			const expected = routingSealedByThisAttempt;
			await clearPendingMessageJournalIfMatch(
				message.chat_id, message.message_id, contextPhaseJournalField("routing"), expected,
				mayDiscardStaleRouting,
			);
			routingSealedByThisAttempt = null;
		};
		const assertFreshRouting = () => {
			if (!isV2Current() || (routingMutationVersion !== null
				&& getProjectsMutationVersion() !== routingMutationVersion))
				throw new Error("Post-admission Project routing scope changed before dispatch.");
		};
		try {
		await publishSelectionDetailsPhases({
			isCurrent: isV2Current,
			routing: async () => {
				if (routingFrame) return routingFrame;
				const discovery = projects ? await projects : null;
				const mutationVersion = discovery?.mutationVersion ?? getProjectsMutationVersion();
				if (!isV2Current() || getProjectsMutationVersion() !== mutationVersion)
					throw new Error("Post-admission Project routing scope changed.");
				const candidates = discovery
					? await collectProjectFocusRoutingCandidates(discovery.projects, null, message.content ?? "")
					: [];
				if (!isV2Current() || getProjectsMutationVersion() !== mutationVersion)
					throw new Error("Post-admission Project routing scope changed.");
				routingMutationVersion = mutationVersion;
				routingFrame = await retainFreshRoutingPhase({
					mutationVersion, getMutationVersion: getProjectsMutationVersion, isCurrent: isV2Current,
					retain: async () => {
						const retained = await retainContextPhaseFrameWithSeal(message, chatKey, identity, "routing", {
							...identity, phase: "routing",
							context: { project_focus_candidates: candidates.slice(0, 40) },
						});
						if (!retained) throw new Error("Post-admission routing frame was not retained.");
						routingSealedByThisAttempt = retained.created ? retained.sealed : null;
						return retained.frame;
					},
					discard: discardUnsentRouting,
				});
				return routingFrame;
			},
			details: async () => {
				recordSendPreparationPhase('selection_details_begin');
				let detailsFrame = await retainContextPhaseFrame(message, chatKey, identity, "details");
				recordSendPreparationPhase('selection_details_replay_checked');
				if (!isV2Current()) throw new Error("Post-admission details owner changed.");
				if (detailsFrame) return detailsFrame;
				selectionDetails ??= collectSelectionDetails();
				void selectionDetails.catch(() => undefined);
				const [[tasks, plan, routedAccounts], projectContext] = await Promise.all([
					observeSelectionDetailsStage(recordSendPreparationPhase, 'routing_metadata', selectionDetails),
					projectDetails ??= collectProjectDetails(),
				]);
				if (!isV2Current()) throw new Error("Post-admission details owner changed.");
				recordSendPreparationPhase('selection_details_retention_begin');
				detailsFrame = await retainContextPhaseFrame(message, chatKey, identity, "details", {
					...identity, phase: "details",
					context: selectionDetailsContext({
						tasks, plan, routedAccounts, project: projectContext,
						focusCatalogMetadata: projectFocusCatalogMetadata,
					}),
				});
				return detailsFrame!;
			},
			send: async (phase, frame) => {
				if (input.inlineStored?.has(phase)) return;
				if (phase === "routing") {
					assertFreshRouting();
					routingDispatchAttempted = true;
				}
				recordSendPreparationPhase(`${phase}_context_ready`);
				await webSocketService.sendMessage("chat_turn_context_ready", frame);
				recordSendPreparationPhase(`${phase}_context_sent`);
			},
		});
		await discardUnsentRouting();
		} catch (error) {
			await discardUnsentRouting();
			throw error;
		}
		return;
	}
	if (!routingFrame) {
		const [projects, tasks, focusCatalog, plan, routedAccounts] = await Promise.all([
			listProjects({ teamId: null }).then((projects) =>
				collectProjectFocusRoutingCandidates(projects, null, message.content ?? "")),
			collectRelatedTaskSnapshots(null, message.chat_id),
			import("./agenticProjectContextService").then((context) =>
				context.collectProjectFocusCatalog({ chatId: message.chat_id })),
			collectAcceptedPlanContext({ chatId: message.chat_id, teamId: null }),
			accounts,
		]);
		if (!isCurrent()) return;
		routingFrame = await retainContextPhaseFrame(message, chatKey, identity, "routing", {
			...identity, phase: "routing",
			context: {
				project_focus_candidates: projects.slice(0, 40),
				related_task_candidates: tasks.slice(0, 60),
				project_focus_catalog: projectFocusCatalogMetadata(focusCatalog),
				...(plan ? { accepted_plan_context: plan } : {}),
				connected_account_directory: routedAccounts?.directory ?? [],
			},
		});
	}
	if (!isCurrent()) return;
	await webSocketService.sendMessage("chat_turn_context_ready", routingFrame);
	let detailsFrame = await retainContextPhaseFrame(message, chatKey, identity, "details");
	if (!detailsFrame) {
		const context = await import("./agenticProjectContextService");
		const { collectCustomRuleDocuments } = await import("./ruleDocumentService");
		const sharedFocus = getActiveProjectFocus(message.chat_id);
		const initialFocus = async () => isCurrent() ? await sharedFocus : null;
		const memoryDocuments = collectCustomRuleDocuments({ chatId: message.chat_id, initialFocus });
		const [memoryDocs, memoryCatalog, focusDocs, projectDocs, detailedAccounts, designSource] = await Promise.all([
			memoryDocuments,
			collectMemoryCatalogForSend(memoryDocuments),
			context.collectPrivateFocusForRequest({ chatId: message.chat_id, text: message.content ?? "", initialFocus }),
			context.collectProjectReferenceDocuments({ chatId: message.chat_id, text: message.content ?? "", initialFocus }),
			accounts,
			collectDesignSource(message.content ?? "", message.chat_id),
		]);
		if (!isCurrent()) return;
		detailsFrame = await retainContextPhaseFrame(message, chatKey, identity, "details", {
			...identity, phase: "details",
			context: {
				custom_memory_documents: memoryDocs.slice(0, 24),
				memory_catalog: memoryCatalog,
				project_focus_documents: focusDocs.slice(0, 8),
				project_context_documents: projectDocs.slice(0, 20),
				connected_account_token_refs: detailedAccounts?.tokenRefs ?? [],
				...(designSource ? { design_source: designSource } : {}),
			},
		});
	}
	if (!isCurrent()) return;
	await webSocketService.sendMessage("chat_turn_context_ready", detailsFrame);
}

/** A reconnect replays the admitted frame and its context under the exact ID. */
async function hasRetainedFastAdmission(chatId: string, messageId: string): Promise<boolean> {
	const sealed = await readPendingMessageJournal(chatId, messageId, MESSAGE_TURN_PREFLIGHT_FIELD);
	if (!sealed) return false;
	const key = chatKeyManager.getKeySync(chatId) || await chatKeyManager.getKey(chatId);
	if (!key) throw new Error("Pending turn has no chat key.");
	const plaintext = await decryptWithChatKey(sealed, key, {
		chatId, fieldName: MESSAGE_TURN_PREFLIGHT_FIELD,
	});
	if (!plaintext) throw new Error("Pending turn journal could not be decrypted.");
	let snapshot: Record<string, unknown>;
	try { snapshot = JSON.parse(plaintext) as Record<string, unknown>; }
	catch { throw new Error("Pending turn journal is invalid."); }
	return isRetainedFastAdmissionSnapshot(snapshot, chatId, messageId);
}

/** Calendar and design accounts share one turn context: directory entries and token-ref inputs concatenate. */
function mergeConnectedAccountSendContexts(
	contexts: Array<Awaited<ReturnType<typeof buildConnectedAccountSendContext>>>,
): Awaited<ReturnType<typeof buildConnectedAccountSendContext>> {
	const present = contexts.filter((context): context is NonNullable<typeof context> => !!context);
	if (present.length === 0) return undefined;
	return {
		directory: present.flatMap((context) => context.directory ?? []),
		tokenRefs: present.flatMap((context) => context.tokenRefs ?? []),
		tokenRefInputs: present.flatMap((context) => context.tokenRefInputs ?? []),
	};
}

async function loadPostAdmissionConnectedAccounts(message: Message): Promise<PreparedConnectedAccountSendContext | undefined> {
	const rows = await listConnectedAccounts();
	const calendarContext = await buildConnectedAccountSendContext({
		rows, appId: "calendar", defaultAllowedActions: ["read"],
	});
	const designContext = await buildConnectedAccountSendContext({ rows, appId: "design" });
	const context = mergeConnectedAccountSendContexts([calendarContext, designContext]);
	return prepareConnectedAccountSendContext({
		chatId: message.chat_id, messageId: message.message_id, context,
	});
}

async function dispatchFastPersonalTurn(input: {
	serviceInstance: ChatSynchronizationService;
	message: Message;
	chat: Chat;
	personalTurn: PersonalChatTurn;
	predecessorVersion: number | null;
	includePreflightChatMetadata: boolean;
	workspaceIdentity: string | null;
	privacyReceipt: PrivacySendReceipt;
	privacyContentChanged: boolean;
	onUserFrameDispatched?: () => void;
	postAdmissionConnectedAccounts?: Promise<PreparedConnectedAccountSendContext | undefined>;
	retainedFastAdmission?: boolean;
	projectFocusIntent?: ProjectFocusSendIntent;
	holdAdmissionUntil?: (completion: Promise<void>) => void;
	supportsAdmissionNow: () => boolean;
	supportsSelectionDetailsV2Now: () => boolean;
	supportsContextFailureNow: () => boolean;
}): Promise<void> {
	const { serviceInstance, message, chat, personalTurn, predecessorVersion,
		includePreflightChatMetadata, workspaceIdentity, privacyReceipt, privacyContentChanged, onUserFrameDispatched,
		postAdmissionConnectedAccounts, retainedFastAdmission, supportsAdmissionNow,
		supportsSelectionDetailsV2Now, supportsContextFailureNow, holdAdmissionUntil } = input;
	const assertCurrentAdmissionScope = () => {
		if (!workspaceIdentity || workspaceIdentity !== getWorkspaceCacheIdentity()
			|| !get(authStore).isAuthenticated || getActiveTeamContextSnapshot().teamId || chat.team_id) {
			throw new Error('Personal phased admission workspace changed.');
		}
	};
	assertCurrentAdmissionScope();
	const earlyTaskPlan = getEarlyPersonalTaskPlanContext(message.chat_id, message.message_id);
	const earlyProjects = reserveFreshProjectRoutingForSend(message.chat_id, message.message_id);
	let projectDiscovery: ReturnType<typeof listFreshProjectsForSend> | undefined;
	const consumeEarlyProjects = () => projectDiscovery ??= earlyProjects?.() ?? listFreshProjectsForSend();
	const initialTeamEpoch = getActiveTeamContextSnapshot().epoch;
	const initialConnection = webSocketService.getConnectionForSend();
	const canUseUnfocusedInline = () => initialConnection !== null
		&& webSocketService.getConnectionForSend() === initialConnection
		&& getWorkspaceCacheIdentity() === workspaceIdentity && get(authStore).isAuthenticated
		&& getActiveTeamContextSnapshot().epoch === initialTeamEpoch
		&& !getActiveTeamContextSnapshot().teamId && !chat.team_id
		&& supportsSelectionDetailsV2Now() && serviceInstance.supportsUnfocusedInlineAdmitContext();
	const takeUnfocusedInline = RUST_SEND_PREP_BUILD && !retainedFastAdmission && !input.projectFocusIntent
		&& !message.voice_mode && !chat.encrypted_active_focus_id && canUseUnfocusedInline()
		? prepareUnfocusedInlineContext({
			chatId: message.chat_id, text: message.content ?? '', projects: consumeEarlyProjects(),
			accounts: postAdmissionConnectedAccounts, taskPlan: earlyTaskPlan, isCurrent: canUseUnfocusedInline,
			recordPhase: recordSendPreparationPhase,
		}) : null;
	recordSendPreparationPhase('admission_credentials_begin');
	const [encryptedChatKey, chatKey, profile] = await Promise.all([
		chatDB.getEncryptedChatKey(message.chat_id),
		chatKeyManager.getKeySync(message.chat_id) || chatKeyManager.getKey(message.chat_id),
		import("./userDB").then(({ userDB }) => userDB.getUserProfile()),
	]);
	if (!encryptedChatKey || !chatKey ||
		!(await ensureChatKeySafeForWrite(message.chat_id, chatKey, "chat turn admission"))) {
		throw new Error(`Saved chat ${message.chat_id} has no safe durable chat key.`);
	}
	const accountId = profile?.user_id;
	if (!accountId || !get(authStore).isAuthenticated) {
		throw new Error("Durable turn admission requires an authenticated account.");
	}
	assertCurrentAdmissionScope();
	recordSendPreparationPhase('admission_credentials_ready');
	const turnId = privacyReceipt.turnId;
	const clientContextRequestId = generateUUID();
	const [{ userProfile: routingProfileStore }, recoveryKeypair, encryptedFields] = await Promise.all([
		import("../stores/userProfile"),
		deriveChatCompletionRecoveryKeypair(encodeBase64Url(chatKey), message.chat_id, CHAT_RECOVERY_KEY_VERSION),
		chatDB.getEncryptedFields(message, message.chat_id),
	]);
	if (!encryptedFields.encrypted_content) throw new Error("Durable turn admission requires encrypted user content.");
	recordSendPreparationPhase('admission_crypto_ready');
	const inferenceRequest: Record<string, unknown> = {
		model_routing_restrictions: RUST_SEND_PREP_BUILD
			? await (await import("./rustCore/send/rustRoutingRestrictions")).rustModelRoutingRestrictionsForTurn(get(routingProfileStore))
			: modelRoutingRestrictionsForTurn(get(routingProfileStore)),
		chat_id: message.chat_id,
		turn_id: turnId,
		recovery_public_key: recoveryKeypair.publicKey,
		chat_key_version: CHAT_RECOVERY_KEY_VERSION,
		client_context_pending: true,
		client_context_request_id: clientContextRequestId,
		parent_id: null,
		broadcast: false,
		encrypted_chat_key: encryptedChatKey,
		is_incognito: false,
		...(message.preserve_draft === true ? { preserve_draft: true } : {}),
		message: {
			message_id: message.message_id,
			role: "user",
			content: message.content,
			created_at: message.created_at,
			sender_name: message.sender_name,
			chat_has_title: (chat.title_v ?? 0) > 0,
			current_chat_title_v: chat.title_v ?? 0,
			current_chat_metadata_v: chat.metadata_v ?? chat.title_v ?? 0,
			// A creator-sent message (spawned chat brief or follow-up) names its job so the
			// server does not classify it as typed by the user.
			...(message.orchestration_job_id ? { orchestration_job_id: message.orchestration_job_id } : {}),
		},
	};
	const project = input.projectFocusIntent && !retainedFastAdmission
		? await prepareProjectFocusForAdmission(input.projectFocusIntent) : null;
	if (project) inferenceRequest.explicit_project_activation = project.activation;
	const expectedMessagesVersion = predecessorVersion ?? preflightExpectedMessagesVersion(chat.messages_v);
	if (expectedMessagesVersion > 0 && !retainedFastAdmission) {
		recordSendPreparationPhase('saved_admission_history_begin');
		inferenceRequest.message_history = await prepareSavedPersonalAdmissionHistory({
			chatId: message.chat_id, messageId: message.message_id, currentContent: message.content ?? '',
			startsChatOver: message.starts_chat_over === true,
			read: () => chatDB.getMessagesForChat(message.chat_id).then(withoutPresentationOnlyEvents),
			category: (row) => resolveHistoryCategoryForInference(row, false,
				(encrypted) => decryptWithChatKey(encrypted, chatKey)),
			assertCurrent: assertCurrentAdmissionScope,
		});
		recordSendPreparationPhase('saved_admission_history_ready');
		const requestMessage = inferenceRequest.message as Record<string, unknown>;
		if (chat.encrypted_active_focus_id) {
			const focus = await decryptWithChatKey(chat.encrypted_active_focus_id, chatKey);
			if (focus && !isProjectFocusId(focus)) inferenceRequest.active_focus_id = focus;
		}
		if (chat.encrypted_focus_phase_state) {
			const phase = await decryptWithChatKey(chat.encrypted_focus_phase_state, chatKey);
			if (phase) inferenceRequest.focus_phase_state = JSON.parse(phase);
		}
		if ((chat.title_v ?? 0) > 0 && chat.encrypted_title) {
			const title = await decryptWithChatKey(chat.encrypted_title, chatKey);
			if (title) requestMessage.current_chat_title = title;
		}
		if (chat.encrypted_chat_summary) {
			const summary = await decryptWithChatKey(chat.encrypted_chat_summary, chatKey);
			if (summary) {
				requestMessage.current_chat_summary = summary;
				requestMessage.current_chat_summary_v = chat.metadata_v ?? chat.title_v ?? 0;
			}
		}
		if (hasAssistantSpeechPreferenceIntent(message.chat_id) && !chat.encrypted_auto_speak_response
			&& !includePreflightChatMetadata) await setAssistantSpeechPreference(message.chat_id, true);
		if ((chat.encrypted_auto_speak_response || hasAssistantSpeechPreferenceIntent(message.chat_id))
			&& await getAssistantSpeechPreference(message.chat_id)) {
			Object.assign(requestMessage, { auto_speak_response: true,
				assistant_speech_lazy_dispatch: true, assistant_response_source_revision: 1 });
		}
		assertCurrentAdmissionScope();
	}
	// Delivery belongs to this admitted call turn, not the saved chat preference.
	if (message.voice_mode && message.voice_call_id && message.voice_turn_id) {
		Object.assign(inferenceRequest.message as Record<string, unknown>, {
			voice_mode: true, voice_call_id: message.voice_call_id, voice_turn_id: message.voice_turn_id,
			...(message.voice_heard_boundary ? { voice_heard_boundary: message.voice_heard_boundary } : {}),
			auto_speak_response: true, assistant_speech_lazy_dispatch: false,
			assistant_response_source_revision: 1,
		});
	}
	const testMockMarker = ((message as unknown) as { testMockMarker?: unknown }).testMockMarker;
	if (typeof testMockMarker === "string" && testMockMarker.trim().length > 0) {
		inferenceRequest.test_mock_marker = testMockMarker;
	}
	// These device-local index keys carry no private body or authority. Missing
	// keys make the backend use its normal detail-request path.
	try {
		const keys = [...new Set([...personalPrivacyMetadataKeys(privacyReceipt), ...await chatDB.getAppSettingsMemoriesMetadataKeys()])];
		if (keys.length) inferenceRequest.app_settings_memories_metadata = keys;
	} catch (error) {
		console.warn("[ChatSyncService:Senders] Device memory index unavailable", error);
	}
	injectTraceparent(inferenceRequest);
	let admission: Record<string, unknown> = {
		protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION,
		chat_id: message.chat_id,
		turn_id: turnId,
		message_id: message.message_id,
		chat_key_version: CHAT_RECOVERY_KEY_VERSION,
		encrypted_chat_key: encryptedChatKey,
		recovery_public_key: recoveryKeypair.publicKey,
		expected_messages_v: expectedMessagesVersion,
		encrypted_user_message: {
			client_message_id: message.message_id,
			chat_id: message.chat_id,
			role: "user",
			encrypted_content: encryptedFields.encrypted_content,
			encrypted_sender_name: encryptedFields.encrypted_sender_name,
			encrypted_pii_mappings: encryptedFields.encrypted_pii_mappings,
			created_at: message.created_at,
			updated_at: message.created_at,
		},
		inference_request: inferenceRequest,
	};
	if (includePreflightChatMetadata) {
		admission.encrypted_chat_metadata = {
			encrypted_title: chat.encrypted_title ?? await encryptWithChatKey("", chatKey),
			encrypted_chat_key: encryptedChatKey,
			created_at: chat.created_at ?? message.created_at,
			updated_at: chat.updated_at ?? message.created_at,
		};
	}
	assertCurrentAdmissionScope();
	const retained = await retainOrReuseDurableTurnPreflight({
		accountId, chatId: message.chat_id, messageId: message.message_id,
		createdAt: message.created_at, finalContent: message.content,
		chatKey, encryptedChatKey, recoveryPublicKey: recoveryKeypair.publicKey,
	}, admission, {
		read: () => readPendingMessageJournal(message.chat_id, message.message_id, MESSAGE_TURN_PREFLIGHT_FIELD),
		commit: (candidate) => commitPendingMessageJournal(
			message.chat_id, message.message_id, MESSAGE_TURN_PREFLIGHT_FIELD, candidate,
		),
	});
	admission = retained.payload;
	if (!retainedFastAdmission && predecessorVersion !== null && admission.expected_messages_v !== predecessorVersion) {
		throw new Error("Retained encrypted turn admission has a stale canonical version.");
	}
	if (privacyContentChanged) {
		const canonical = admission.encrypted_user_message as { encrypted_content: string; encrypted_pii_mappings?: string | null };
		await reconcileOptimisticUserCiphertext(message.chat_id, message.message_id, message.created_at,
			canonical.encrypted_content, undefined, canonical.encrypted_pii_mappings ?? null);
		serviceInstance.dispatchEvent(new CustomEvent("chatUpdated", { detail: {
			chat_id: message.chat_id, type: "message_updated", newMessage: message,
		} }));
	}
	bindPersonalChatTurn(personalTurn, admission.turn_id as string);
	initialChatHistoryGate.bind(message.chat_id, message.message_id, admission.turn_id as string);
	const retainedRequest = admission.inference_request as Record<string, unknown>;
	const contextWorkspace = getWorkspaceCacheIdentity();
	const contextTeam = getActiveTeamContextSnapshot();
	const contextConnection = webSocketService.getConnectionForSend();
	let contextRejected = false;
	let contextFailureReported = false;
	const reportContextFailure = async () => {
		if (contextFailureReported) return;
		contextFailureReported = true;
		try {
			await publishContextPreparationFailure({
				identity: {
					chat_id: message.chat_id, turn_id: admission.turn_id as string,
					message_id: message.message_id,
					request_id: retainedRequest.client_context_request_id as string,
				},
				isCurrent: () => (contextRejected || isContextAttemptCurrent())
					&& contextWorkspace !== null
					&& getWorkspaceCacheIdentity() === contextWorkspace
					&& get(authStore).isAuthenticated
					&& getActiveTeamContextSnapshot().epoch === contextTeam.epoch
					&& !contextTeam.teamId && !chat.team_id,
				supportsFailure: () => supportsContextFailureNow() && webSocketService.isConnected(),
				send: (frame) => webSocketService.sendMessage("chat_turn_context_failed", frame),
			});
		} catch {
			console.warn("[ChatSyncService:Senders] Context failure notification unavailable");
		}
	};
	const { isCurrentAttempt: isContextAttemptCurrent, settled, cancel } = watchFastAdmissionCompletion({
		chatId: message.chat_id, messageId: message.message_id,
		turnId: admission.turn_id as string,
		requestId: retainedRequest.client_context_request_id as string,
		committedMessagesVersion: Number(admission.expected_messages_v) + 1,
		onContextRejected: () => { contextRejected = true; void reportContextFailure(); },
		onJournalFailure: () => {
			if (contextWorkspace === getWorkspaceCacheIdentity() && get(authStore).isAuthenticated
				&& getActiveTeamContextSnapshot().epoch === contextTeam.epoch
				&& contextConnection !== null && webSocketService.getConnectionForSend() === contextConnection) {
				webSocketService.forceReconnect("chat admission journal finalization failed");
			}
		},
	});
	holdAdmissionUntil?.(settled);
	if (!supportsAdmissionNow()) {
		cancel();
		await updateMessageStatusForSendRetry(serviceInstance, message, "waiting_for_internet");
		throw new PendingAdmissionCompatibilityError();
	}
	const consumePreparedInventory = reservePreparedProjectInventory(message.chat_id, message.message_id);
	const started = performance.now();
	const releaseDraftCleanup = reserveDraftContextDispatch(
		message.chat_id, admission.turn_id as string, reportContextFailure, message.message_id,
	);
	const contextIdentity = {
		chat_id: message.chat_id, turn_id: admission.turn_id as string,
		message_id: message.message_id, request_id: retainedRequest.client_context_request_id as string,
	};
	let inlineAcks: ReturnType<typeof watchInlineContextAcks> | null = null;
	const prepareInlineAdmitFrame = async (plain: Record<string, unknown>) => {
		const prepared = consumePreparedInventory?.take() ?? null;
		const isCurrent = () => { try { assertCurrentAdmissionScope(); return true; } catch { return false; } };
		return attachInlineAdmitDetails({
			frame: plain, activationId: prepared?.focus.activation_id, identity: contextIdentity,
			recordPhase: recordSendPreparationPhase,
			retain: async (phase, proposed) => (await retainContextPhaseFrame(
				message, chatKey, contextIdentity, phase, proposed)) !== null,
			details: async () => {
				if (!prepared) return null;
				// Read while the user typed when still recent; the server checks each version.
				const typed = claimPrewarmedTaskPlanContext(message.chat_id);
				const [[tasks, plan, routedAccounts], projectContext] = await Promise.all([
					Promise.all([
						typed?.tasks ?? collectRelatedTaskSnapshots(null, message.chat_id),
						typed?.plan ?? collectAcceptedPlanContext({ chatId: message.chat_id, teamId: null }),
						postAdmissionConnectedAccounts ?? Promise.resolve(undefined),
					]),
					collectProjectSendContextDetails(message.chat_id, message.content ?? "", isCurrent,
						Promise.resolve(prepared), recordSendPreparationPhase),
				]);
				return isCurrent() ? selectionDetailsContext({
					tasks, plan, routedAccounts, project: projectContext,
					focusCatalogMetadata: projectFocusCatalogMetadata,
				}) : null;
			},
		});
	};
	const prepareUnfocusedAdmitFrame = (plain: Record<string, unknown>) => {
		const prepared = takeUnfocusedInline?.();
		return prepared && attachUnfocusedInlineContext({
			frame: plain, prepared, identity: contextIdentity,
			retain: async (phase, proposed) => {
				const retained = await retainContextPhaseFrameWithSeal(message, chatKey, contextIdentity, phase, proposed);
				return retained?.created ? retained.sealed : null;
			},
			discard: async (phase, sealed) => {
				await clearPendingMessageJournalIfMatch(
					message.chat_id, message.message_id, contextPhaseJournalField(phase), sealed, canUseUnfocusedInline,
				);
			},
		});
	};
	const ackAbort = new AbortController();
	const admissionAck = waitForPreflightAcknowledgement(
		admission.turn_id as string, webSocketService, recordPreflightDebugStep, ackAbort.signal, true,
	);
	void admissionAck.catch(() => undefined);
	try {
		assertCurrentAdmissionScope();
		if (retainedRequest.explicit_project_activation && !serviceInstance.supportsProjectTurnAdmission()) {
			throw new PendingAdmissionCompatibilityError();
		}
		if (!(await ensureChatKeySafeForWrite(message.chat_id, chatKey, 'phased admission dispatch'))) {
			throw new Error('Personal phased admission chat key changed before dispatch.');
		}
		const privacyTransport = await attachFreshPrivacyReceipt(admission, privacyReceipt, message);
		assertCurrentAdmissionScope();
		const inventoryRevision = project || retainedFastAdmission ? undefined : consumePreparedInventory?.readyRevision();
		const plainFrame = inventoryRevision ? { ...admission, prepared_project_inventory_revision: inventoryRevision } : admission;
		// The confirmed activation or the current unfocused scope determines which
		// already-prepared context can travel in the first frame.
		const inlineFrame = RUST_SEND_PREP_BUILD && inventoryRevision && supportsSelectionDetailsV2Now()
			&& serviceInstance.supportsInlineAdmitContext()
			? await prepareInlineAdmitFrame(plainFrame)
			: await prepareUnfocusedAdmitFrame(plainFrame);
		assertCurrentAdmissionScope();
		const frame = inlineFrame ?? plainFrame;
		inlineAcks = inlineFrame ? watchInlineContextAcks(contextIdentity, webSocketService) : null;
		if (privacyTransport) await webSocketService.sendMessage("chat_turn_admit", frame, privacyTransport);
		else await webSocketService.sendMessage("chat_turn_admit", frame);
		recordPreflightDebugStep("admission_frame_dispatched", {
			turnId: admission.turn_id, elapsedMs: performance.now() - started,
		});
		onUserFrameDispatched?.();
		// The backend commits the user row before this exact-turn ACK. Prepare and
		// consume context only then; a rejected frame cannot publish a phase.
		void admissionAck.then(async (ack) => {
			if (ack.state === 'LEGACY') markPersonalChatTurnLegacy(personalTurn);
			// The server committed this turn's user row at expected+1: a follow-up may
			// now be admitted at once and waits server-side as Queued
			// (feature.chat-queued-followups admission.synced). Legacy turns keep
			// waiting for terminal persistence.
			else admitPersonalChatTurn(personalTurn, Number(admission.expected_messages_v) + 1);
			recordSendPreparationPhase('admission_ack');
			forgetVersionConflict(message.message_id);
			initialChatHistoryGate.acknowledge(message.chat_id, message.message_id, admission.turn_id as string, contextWorkspace);
			if (project && ack.project_focus?.project_id === project.activation.project_id
				&& ack.project_focus.focus_id === project.activation.focus_id) {
				void serviceInstance.applyConfirmedFocusActivation(message.chat_id, ack.project_focus.focus_id, project.name)
					.catch(() => console.warn("[ChatSyncService:Senders] Project Focus display unavailable"));
			}
			let inlineStored: ReadonlySet<string> | undefined;
			if (inlineAcks) {
				const settled = await inlineAcks.result;
				recordSendPreparationPhase('inline_context_acks_settled');
				if (settled === 'rejected' || settled === 'abandoned' || settled.resend.size === 0) return;
				// A phase the server did not apply is built fresh for the
				// confirmed focus; its pre-admission copy must not be replayed.
				await Promise.all([...settled.resend].map((phase) =>
					clearPendingMessageJournal(message.chat_id, message.message_id, contextPhaseJournalField(phase))));
				inlineStored = settled.stored;
			}
			await publishPostAdmissionContext({
				message, chat, admission, postAdmissionConnectedAccounts, consumeEarlyProjects, supportsSelectionDetailsV2Now,
				consumePreparedInventory, admittedProjectFocus: project ? null : ack.project_focus, inlineStored,
				skipProjectDiscovery: !project && Boolean(ack.project_focus),
				contextRejected: () => contextRejected || !isContextAttemptCurrent()
					|| !isDraftContextDispatchActive(message.chat_id, admission.turn_id as string),
			});
		}, async (error) => {
			const sameAccount = () => contextWorkspace !== null
				&& getWorkspaceCacheIdentity() === contextWorkspace
				&& get(authStore).isAuthenticated
				&& getActiveTeamContextSnapshot().epoch === contextTeam.epoch
				&& !contextTeam.teamId && !chat.team_id;
			const stillOwned = () => sameAccount() && isContextAttemptCurrent();
			cancel();
			if (isVersionConflict(error)) {
				failPersonalChatTurn(personalTurn, error);
				await endConflictedTurn(message.message_id, {
					isCurrent: sameAccount,
					dropFrame: () => clearTurnJournals(message.chat_id, message.message_id),
					setStatus: (status) => updateMessageStatusForSendRetry(serviceInstance, message, status),
					reconnect: () => webSocketService.forceReconnect("chat version changed before the question arrived"),
				});
			} else if (error instanceof PreflightRejectionError && !isChatGoneRejection(error) && stillOwned()) {
				// Refused: laid aside as not sent, instead of looking as if an answer were coming,
				// and the next question of this chat does not wait for it.
				failPersonalChatTurn(personalTurn, error);
				await updateMessageStatusForSendRetry(serviceInstance, message, "waiting_for_internet");
			} else if (isPreflightAcknowledgementTimeout(error)) {
				await recoverTimedOutAdmission({
					isCurrent: stillOwned,
					persistWaiting: () => updateMessageStatusForSendRetry(serviceInstance, message, "waiting_for_internet"),
					reconnect: () => webSocketService.forceReconnect("chat admission acknowledgement timed out"),
				});
			}
			console.warn("[ChatSyncService:Senders] Admission acknowledgement unavailable", error);
		}).catch(async (error) => {
			cancel();
			await reportContextFailure();
			console.warn("[ChatSyncService:Senders] Post-admission context unavailable", error);
		}).finally(async () => {
			if (contextRejected) await reportContextFailure();
			releaseDraftCleanup();
		});
	} catch (error) {
		cancel();
		inlineAcks?.cancel();
		releaseDraftCleanup();
		ackAbort.abort();
		if (isReceiptConnectionMismatch(error) && contextWorkspace === getWorkspaceCacheIdentity()) {
			await updateMessageStatusForSendRetry(serviceInstance, message, "waiting_for_internet");
			webSocketService.forceReconnect("chat privacy receipt connection changed");
			return;
		}
		const status = await recordMessageDispatchFailure(serviceInstance, message, true);
		if (status !== "waiting_for_internet") throw error;
	}
}

/** Creator link fields of a spawned chat, sent on the storage package; the server verifies the start_chat job. */
function orchestrationMetadata(
	chat: { creator_chat_id?: string | null } | null | undefined,
	message: { orchestration_job_id?: string },
): Record<string, string> {
	return {
		...(chat?.creator_chat_id ? { creator_chat_id: chat.creator_chat_id } : {}),
		...(chat?.creator_chat_id && message.orchestration_job_id ? { orchestration_job_id: message.orchestration_job_id } : {}),
	};
}

export async function sendNewMessageImpl(
	serviceInstance: ChatSynchronizationService,
	message: Message,
	encryptedSuggestionToDelete?: string | null,
	connectedAccountContext?: PreparedConnectedAccountSendContext,
	projectFocusIntent?: ProjectFocusSendIntent,
	newLocalChat?: boolean,
	reservedTurn?: PersonalChatTurn,
	onUserFrameDispatched?: () => void,
	fastAdmissionAllowed = false,
	postAdmissionConnectedAccounts?: Promise<PreparedConnectedAccountSendContext | undefined>,
	supportsAdmissionNow: () => boolean = () => false,
	supportsSelectionDetailsV2Now: () => boolean = () => false,
	supportsContextFailureNow: () => boolean = () => false,
	holdAdmissionUntil?: (completion: Promise<void>) => void,
): Promise<void> {
	const personalTurn = reservedTurn ?? reservePersonalChatTurn(message.chat_id, message.message_id);
	noteLocalSend(message.message_id);
	const voiceDiagnostics = createVoiceCallSendDiagnostics(message);
	voiceDiagnostics.enter('sender');
	const testMockMarker = ((message as unknown) as { testMockMarker?: unknown }).testMockMarker;
	// Check WebSocket connection status using public getter
	const isConnected = serviceInstance.webSocketConnected_FOR_SENDERS_ONLY;

	if (!isConnected) {
		console.warn(
			"[ChatSyncService:Senders] WebSocket not connected. Message saved locally with 'waiting_for_internet' status."
		);

		// Show notification to inform user that message couldn't be sent
		notificationStore.warning(
			"Connection lost. Your message will be sent when you're back online.",
			5000, // Auto-dismiss after 5 seconds
			true // Dismissible
		);

		// Update message status to 'waiting_for_internet' if it's currently 'sending'
		// This ensures the UI shows the correct status when offline.
		// IMPORTANT: Use updateMessageStatus() NOT spread→saveMessage(). saveMessage() calls
		// encryptMessageFields() → getOrGenerateChatKey(), which silently generates a new
		// random key if the chat key is absent from the in-memory cache, re-encrypting the
		// message and causing "[Content decryption failed]" on the sender's device.
		if (message.status === "sending") {
			try {
				await setMessageStatus(message, "waiting_for_internet");

				// Dispatch event to update UI with new status
				serviceInstance.dispatchEvent(
					new CustomEvent("messageStatusChanged", {
						detail: {
							chatId: message.chat_id,
							messageId: message.message_id,
							status: "waiting_for_internet"
						}
					})
				);

				console.debug(
					`[ChatSyncService:Senders] Updated message ${message.message_id} status to 'waiting_for_internet'`
				);
			} catch (dbError) {
				console.error(
					`[ChatSyncService:Senders] Error updating message status to 'waiting_for_internet' for ${message.message_id}:`,
					dbError
				);
			}
		}

		failPersonalChatTurn(personalTurn, new Error('Encrypted chat turn is waiting for a connection.'));
		return;
	}

	// Get the chat: trace the entire sendNewMessageImpl pipeline
	const tracer = getTracer();
	const implSpan = tracer.startSpan('message.send.sendNewMessageImpl', {
		attributes: { 'message.chat_id': message.chat_id }
	});

	try {
	// DUAL-PHASE ARCHITECTURE - Phase 1: Send ONLY plaintext for AI processing
	// Encrypted data will be sent separately after preprocessing completes via chat_metadata_for_encryption event

	// CRITICAL: Determine if this is a NEW chat or FOLLOW-UP message
	// Check if chat has existing messages (messages_v > 1, since current message is #1 for new chats)
	// NOT just encrypted_title, because title generation might have been skipped/failed
	// Also check if this is an incognito chat
	let chat: Chat | null = null;
	let isIncognitoChat = false;
	let durablePreflightId: string | null = null;

	// First check if it's an incognito chat
	const { incognitoChatService } = await import("./incognitoChatService");
	try {
		chat = await incognitoChatService.getChat(message.chat_id);
		if (chat) {
			isIncognitoChat = true;
		}
	} catch {
		// Not an incognito chat, continue to check IndexedDB
	}
	if (!chat && isIncognitoResend(message.message_id)) {
		// Incognito was switched off meanwhile: the question went with its chat and is never sent as a saved one.
		failPersonalChatTurn(personalTurn, new Error("The Incognito chat is gone."));
		return;
	}
	// Written while the connection was away and sent now: it no longer waits for the next one.
	if (isIncognitoChat && message.status === "waiting_for_internet") await setMessageStatus(message, "sending");

	// If not found in incognito service, check IndexedDB
	if (!chat) {
		chat = await chatDB.getChat(message.chat_id);
	}
	const sendWorkspaceIdentity = getWorkspaceCacheIdentity();
	const sendTeamContext = getActiveTeamContextSnapshot();
	const sendActiveChatId = activeChatStore.get();
	let newChatActivated = sendActiveChatId === message.chat_id;
	const assertTeamSendScope = () => {
		const activeChatId = activeChatStore.get();
		if (newLocalChat && activeChatId === message.chat_id) newChatActivated = true;
		if (!chat?.team_id || !sendWorkspaceIdentity || sendTeamContext.teamId !== chat.team_id
			|| getWorkspaceCacheIdentity() !== sendWorkspaceIdentity
			|| getActiveTeamContextSnapshot().epoch !== sendTeamContext.epoch
			|| !isSendRouteCurrent({ teamId: chat.team_id, messageChatId: message.chat_id,
				initialActiveChatId: sendActiveChatId, activeChatId, newLocalChat: !!newLocalChat,
				newChatActivated })) {
			throw new Error("Team AI history scope changed before send");
		}
	};

	// A visible assistant reply may still be awaiting its encrypted canonical
	// storage acknowledgement. The next preflight must use that committed
	// version, never the optimistic IndexedDB message count.
	const usesPersonalRecovery = !!chat && !chat.team_id && !isIncognitoChat
		&& !chat.is_sub_chat && !chat.parent_id;
	let predecessorVersion: number | null = null;
	let retainedJournal = false;
	if (usesPersonalRecovery) {
		try {
			voiceDiagnostics.enter('predecessor');
			voiceDiagnostics.enter('predecessor_wait');
			recordSendPreparationPhase('personal_predecessor_begin');
			predecessorVersion = await awaitPersonalChatPredecessor(personalTurn);
			recordSendPreparationPhase('personal_predecessor_ready');
			voiceDiagnostics.enter('journal_read');
			retainedJournal = !!(await readPendingMessageJournal(
				message.chat_id, message.message_id, MESSAGE_TURN_PREFLIGHT_FIELD,
			));
			const mayRecoverReplies = !retainedJournal && personalTurn.predecessor === null && (chat?.messages_v ?? 0) > 1;
			// The Rust core proves from its reply-settled marker that no completed reply
			// can be missing locally; only then the discovery round trip is skipped.
			const replyRecoverySkipped = mayRecoverReplies && sendWorkspaceIdentity !== null
				&& await (await import('./rustCore/send/rustReplySettled')).maySkipReplyRecovery(
					message.chat_id, sendWorkspaceIdentity, chat?.messages_v ?? 0);
			if (replyRecoverySkipped) recordSendPreparationPhase('personal_reply_recovery_skipped');
			if (mayRecoverReplies && !replyRecoverySkipped) {
				voiceDiagnostics.enter('reply_discovery');
				recordSendPreparationPhase('personal_reply_recovery_begin');
				const { recoverCompletedRepliesBeforeSend } = await import('./chatSyncServiceHandlersRecovery');
				predecessorVersion = await recoverCompletedRepliesBeforeSend(serviceInstance, message.chat_id);
				chat = await chatDB.getChat(message.chat_id) ?? chat;
				recordSendPreparationPhase('personal_reply_recovery_ready');
			}
			if (chat && !retainedJournal && needsServerVersion(message.message_id)) {
				predecessorVersion = await serverVersionForRetry(chat);
			}
			// A retained frame binds created_at in its encrypted intent MAC. A retry
			// after a long disconnect must preserve that exact timestamp and identity.
			if (!retainedJournal) {
				voiceDiagnostics.enter('optimistic_timestamp');
				recordSendPreparationPhase('personal_timestamp_begin');
				const committedMessages = await chatDB.getMessagesForChat(message.chat_id);
				const createdAt = nextPersonalUserCreatedAt(
					Math.floor(Date.now() / 1000), message.created_at, committedMessages, message.message_id,
				);
				await reconcileOptimisticUserCreatedAt(
					message.chat_id, message.message_id, message.created_at, createdAt,
				);
				message.created_at = createdAt;
				recordSendPreparationPhase('personal_timestamp_ready');
			}
		} catch (error) {
			await updateMessageStatusForSendRetry(serviceInstance, message, "failed");
			throw error;
		}
	}

	// Personal and incognito turns always invoke AI; preserve their early gate.
	voiceDiagnostics.enter('model_admission');
	recordSendPreparationPhase('personal_model_gate_begin');
	if ((!chat?.team_id || isIncognitoChat) && await blockSendWithoutConfiguredAiModels(serviceInstance, message)) {
		failPersonalChatTurn(personalTurn, new Error('AI model admission blocked this chat turn.'));
		return;
	}

	// Fresh Personal authority gates text on every path, including retries. The
	// key and recovery work below remains independent of focus preparation.
	let privacyReceipt: PrivacySendReceipt | null = null;
	recordSendPreparationPhase('personal_model_gate_ready');
	let privacyContentChanged = false;
	if (!chat?.team_id && !isIncognitoChat && get(authStore).isAuthenticated) {
		voiceDiagnostics.enter('personal_privacy');
		recordSendPreparationPhase('personal_privacy_authority_begin');
		const readCurrentPrivacy = async () => {
			const early = await takeEarlyProjectPrivacy(message.chat_id, message.message_id);
			if (early && canReuseEarlyPersonalPrivacyReceipt(early)) {
				recordSendPreparationPhase('project_privacy_prepare_reused');
				return early;
			}
			const prewarmed = await takePrewarmedReceipt(recordSendPreparationPhase);
			if (prewarmed) return prewarmed;
			return freshPersonalPrivacyForSend(generateUUID());
		};
		[privacyReceipt] = await Promise.all([
			readCurrentPrivacy(),
			chatKeyManager.getKey(message.chat_id),
		]);
		const filtered = filterWithFreshPersonalPrivacy(message.content ?? "", privacyReceipt, message);
		recordSendPreparationPhase('personal_privacy_authority_ready');
		privacyContentChanged = message.content !== filtered.content;
		message.content = filtered.content;
		if (filtered.mappings.length) message.pii_mappings = [...(message.pii_mappings ?? []), ...filtered.mappings];
	}

	// Use title_v to determine if the chat already has a title generated.
	// Previously used (messages_v > 1) as a proxy, but this was unreliable due to race conditions:
	// Between handleSend creating the chat (messages_v=1) and this function reading it back,
	// messages_v could be incremented by concurrent operations (AI response handler, sync service),
	// causing the backend to skip title/icon/category generation for new chats.
	// title_v starts at 0 and only increments to 1 when a title is actually stored — the correct signal.
	const chatHasTitle = (chat?.title_v ?? 0) > 0;
	const includePreflightChatMetadata = shouldIncludePreflightChatMetadata(
		chat?.messages_v, chat?.chat_visibility, predecessorVersion,
	);

	// A normal personal text turn can be admitted in one durable frame. The server
	// validates immutable history for this protocol. Saved chats still prepare
	// their full existing history; Project/Task/Plan collectors run after admission.
	const retainedFastAdmission = usesPersonalRecovery && retainedJournal
		? await hasRetainedFastAdmission(message.chat_id, message.message_id) : false;
	if (retainedFastAdmission && !supportsAdmissionNow()) {
		await updateMessageStatusForSendRetry(serviceInstance, message, "waiting_for_internet");
		throw new PendingAdmissionCompatibilityError();
	}
	const admissionText = await withoutDesignReference(message.content ?? "");
	const fastPersonalText = selectPersonalPhasedAdmission(fastAdmissionAllowed, retainedJournal, retainedFastAdmission) && usesPersonalRecovery
		&& (retainedFastAdmission ||
			(predecessorVersion ?? preflightExpectedMessagesVersion(chat?.messages_v)) > 0
			|| includePreflightChatMetadata)
		&& (!projectFocusIntent || serviceInstance.supportsProjectTurnAdmission())
		// A turn that keeps its draft (the timeline, a wiki question) says so in the
		// admitted request. Call turns keep their own delivery path.
		&& (message.preserve_draft !== true || retainedFastAdmission
			|| (!message.voice_mode && serviceInstance.supportsDraftKeepingAdmission()))
		&& !((message as unknown as { broadcast?: boolean }).broadcast)
		&& !encryptedSuggestionToDelete && (!connectedAccountContext || retainedFastAdmission)
		&& typeof message.content === "string"
		&& !admissionText.includes("```")
		&& !admissionText.includes("embed_id")
		&& !message.content.includes("@memory")
		&& !message.content.includes("| ");
	if (fastPersonalText && chat) {
		voiceDiagnostics.enter('fast_admission');
		await dispatchFastPersonalTurn({
			serviceInstance, message, chat, personalTurn, predecessorVersion,
			includePreflightChatMetadata, workspaceIdentity: sendWorkspaceIdentity,
			privacyReceipt: privacyReceipt!, privacyContentChanged, onUserFrameDispatched,
			retainedFastAdmission, projectFocusIntent, supportsAdmissionNow, supportsSelectionDetailsV2Now, supportsContextFailureNow,
			holdAdmissionUntil,
			postAdmissionConnectedAccounts: postAdmissionConnectedAccounts
				?? (connectedAccountContext ? Promise.resolve(connectedAccountContext)
					: loadPostAdmissionConnectedAccounts(message)),
		});
		return;
	}
	// If a local draft changed classification while connected-account discovery
	// ran, retain the complete legacy payload and its token references.
	if (postAdmissionConnectedAccounts) {
		voiceDiagnostics.enter('connected_accounts');
		connectedAccountContext = await postAdmissionConnectedAccounts;
	}

	console.debug(
		`[ChatSyncService:Senders] Chat has title: ${chatHasTitle} (title_v: ${chat?.title_v}, messages_v: ${chat?.messages_v}) - ${includePreflightChatMetadata ? "NEW CHAT" : "FOLLOW-UP"}, isIncognito: ${isIncognitoChat}`
	);

	// ========================================================================
	// CLIENT-SIDE CODE BLOCK EXTRACTION
	// Extract code blocks from user message BEFORE sending to server.
	// This avoids round-trips (server extract → send_embed_data → store_embed).
	// Client creates embeds locally, encrypts them, and sends everything in one request.
	// ========================================================================
	let processedContent = message.content;
	voiceDiagnostics.enter('embed_preparation');
	// Saved-message embed IDs are keyed by the chat secret. This keeps retries
	// stable without exposing a public plaintext guessing oracle in embed IDs.
	const extractionChatKey = isIncognitoChat ? null :
		(chatKeyManager.getKeySync(message.chat_id) || await chatKeyManager.getKey(message.chat_id));
	if (!isIncognitoChat && !extractionChatKey) {
		throw new Error(`Saved chat ${message.chat_id} has no chat key for stable embed IDs.`);
	}
	const extractedEmbedId = async (kind: "code" | "sheet", start: number, source: string) =>
		extractionChatKey
			? stableMessageEmbedId(extractionChatKey, message.chat_id, message.message_id, kind, start, source)
			: generateUUID();
	const extractedCodeEmbeds: Array<{
		embed_id: string;
		type: string;
		content: string; // TOON-encoded
		text_preview: string;
		status: string;
		language?: string;
		filename?: string;
	}> = [];

	// Only extract code blocks if content contains potential code blocks (performance optimization)
	if (processedContent && processedContent.includes("```")) {
		const { encode: toonEncode } = await import("@toon-format/toon");
		const { embedStore } = await import("./embedStore");

		// Regex to match markdown code blocks: ```language:filename\ncontent\n``` or ```language\ncontent\n```
		// Skip JSON blocks that are already embed references
		const codeBlockPattern =
			/```([a-zA-Z0-9_+\-#.]*?)(?::([^\n`]+))?\n([\s\S]*?)\n```/g;

		// Find all code blocks and replace with embed references
		let match: RegExpExecArray | null;
		const replacements: Array<{
			start: number;
			end: number;
			replacement: string;
		}> = [];

		while ((match = codeBlockPattern.exec(processedContent)) !== null) {
			const fullMatch = match[0];
			let language = (match[1] || "").trim();
			let filename = match[2]?.trim() || null;
			let codeContent = match[3];

			// FIX: If language/filename not in fence line, check first content line
			// LLMs sometimes put "python:backend/main.py" in content instead of fence line
			if ((!language || !filename) && codeContent) {
				const lines = codeContent.split("\n");
				if (lines.length > 0) {
					const firstLine = lines[0].trim();
					// Check if first line matches language:filename pattern
					if (firstLine.includes(":") && !firstLine.startsWith("#")) {
						const langFileMatch = firstLine.match(
							/^([a-zA-Z0-9_+\-#.]+):([^\s:]+)$/
						);
						if (langFileMatch) {
							if (!language) language = langFileMatch[1];
							if (!filename) filename = langFileMatch[2];
							// Remove the first line from code content since it's metadata
							codeContent = lines.slice(1).join("\n");
						}
					}
				}
			}

			if (shouldSkipClientCodeBlockExtraction(language, codeContent)) {
				console.debug(
					`[ChatSyncService:Senders] Skipping protocol/existing embed code block: ${language}`
				);
				continue; // Keep as-is
			}

			// Generate embed ID
			const embedId = await extractedEmbedId("code", match.index, fullMatch);

			// Create embed content structure
			const embedContent = {
				type: "code",
				language: language || "text",
				code: codeContent,
				filename: filename,
				status: "finished",
				line_count: codeContent ? codeContent.split("\n").length : 0
			};

			// Encode to TOON format for storage efficiency
			let toonContent: string;
			try {
				toonContent = toonEncode(embedContent);
			} catch {
				// Fallback to JSON if TOON encoding fails
				toonContent = JSON.stringify(embedContent);
			}

			// Create text preview (first line of code or language)
			const textPreview = filename
				? `${filename}${language ? ` (${language})` : ""}`
				: language
					? `${language} code block`
					: "Code block";

			// Store embed locally in EmbedStore (will be encrypted with master key)
			const now = Date.now();
			const embedData = {
				embed_id: embedId,
				type: "code-code", // Frontend embed type for code
				status: "finished",
				content: toonContent,
				text_preview: textPreview,
				createdAt: now,
				updatedAt: now
			};

			try {
				await embedStore.put(`embed:${embedId}`, embedData, "code-code");
				console.debug(
					`[ChatSyncService:Senders] Stored code embed ${embedId} locally`
				);
			} catch (storeError) {
				console.error(
					`[ChatSyncService:Senders] Failed to store code embed ${embedId}:`,
					storeError
				);
				continue; // Skip this code block if storage fails
			}

			// Add to extracted embeds list (for sending to server)
			extractedCodeEmbeds.push({
				embed_id: embedId,
				type: "code", // Server type (will be converted to 'code-code' on client)
				content: toonContent,
				text_preview: textPreview,
				status: "finished",
				language: language || undefined,
				filename: filename || undefined
			});

			// Create embed reference JSON block to replace the code block
			const embedReference = `\`\`\`json\n{"type": "code", "embed_id": "${embedId}"}\n\`\`\``;

			replacements.push({
				start: match.index,
				end: match.index + fullMatch.length,
				replacement: embedReference
			});
		}

		// Apply replacements in reverse order to maintain correct indices
		if (replacements.length > 0) {
			replacements.sort((a, b) => b.start - a.start);
			for (const { start, end, replacement } of replacements) {
				processedContent =
					processedContent.slice(0, start) + replacement + processedContent.slice(end);
			}
			console.info(
				`[ChatSyncService:Senders] Extracted ${extractedCodeEmbeds.length} code blocks from user message, replaced with embed references`
			);
		}
	}

	// ========================================================================
	// CLIENT-SIDE TABLE EXTRACTION
	// Extract markdown tables from user message BEFORE sending to server.
	// Similar to code block extraction - avoids round-trips.
	// ========================================================================
	const extractedTableEmbeds: Array<{
		embed_id: string;
		type: string;
		content: string; // TOON-encoded
		text_preview: string;
		status: string;
		rows?: number;
		cols?: number;
		title?: string;
	}> = [];

	// Only extract tables if content contains potential tables (lines starting with |)
	if (processedContent && processedContent.includes("|")) {
		const { encode: toonEncode } = await import("@toon-format/toon");
		const { embedStore } = await import("./embedStore");

		// Pattern to match markdown table rows (lines starting and ending with |)
		const tableRowPattern = /^\|.*\|$/;
		const lines = processedContent.split("\n");

		// Find consecutive table rows
		let tableStart = -1;
		let tableLines: string[] = [];
		const tableReplacements: Array<{
			start: number;
			end: number;
			replacement: string;
		}> = [];

		// Track character positions
		let charPos = 0;

		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			const trimmedLine = line.trim();

			if (tableRowPattern.test(trimmedLine)) {
				// This is a table row
				if (tableStart === -1) {
					tableStart = charPos;
				}
				tableLines.push(line);
			} else {
				// Not a table row - check if we have a complete table
				if (tableLines.length >= 2) {
					// Need at least header + separator (or data)
					// Extract table content
					const tableContent = tableLines.join("\n");

					// Count rows and columns
					const rows = tableLines.length - 2; // Subtract header and separator
					const headerLine = tableLines[0].trim();
					const cols = (headerLine.match(/\|/g) || []).length - 1;

					if (rows >= 0 && cols > 0) {
						// Valid table
						const embedId = await extractedEmbedId("sheet", tableStart, tableContent);

						// Check for title comment before table
						let title: string | undefined;
						if (i > tableLines.length && lines[i - tableLines.length - 1]) {
							const prevLine = lines[i - tableLines.length - 1].trim();
							const titleMatch = prevLine.match(/<!--\s*title:\s*"([^"]+)"\s*-->/);
							if (titleMatch) {
								title = titleMatch[1];
							}
						}

						// Create embed content structure
						const embedContent = {
							type: "sheet",
							code: tableContent,
							title: title,
							rows: rows,
							cols: cols,
							status: "finished"
						};

						// Encode to TOON format
						let toonContent: string;
						try {
							toonContent = toonEncode(embedContent);
						} catch {
							toonContent = JSON.stringify(embedContent);
						}

						// Create text preview
						const textPreview = title || `${rows} rows × ${cols} columns`;

						// Store embed locally
						const now = Date.now();
						const embedData = {
							embed_id: embedId,
							type: "sheets-sheet",
							status: "finished",
							content: toonContent,
							text_preview: textPreview,
							createdAt: now,
							updatedAt: now
						};

						try {
							await embedStore.put(`embed:${embedId}`, embedData, "sheets-sheet");
							console.debug(
								`[ChatSyncService:Senders] Stored table embed ${embedId} locally`
							);

							// Add to extracted embeds list
							extractedTableEmbeds.push({
								embed_id: embedId,
								type: "sheet",
								content: toonContent,
								text_preview: textPreview,
								status: "finished",
								rows: rows,
								cols: cols,
								title: title
							});

							// Create embed reference
							const embedReference = `\`\`\`json\n{"type": "sheet", "embed_id": "${embedId}"}\n\`\`\``;
							const tableEnd = charPos; // End is at current position (before non-table line)

							tableReplacements.push({
								start: tableStart,
								end: tableEnd,
								replacement: embedReference
							});
						} catch (storeError) {
							console.error(
								`[ChatSyncService:Senders] Failed to store table embed:`,
								storeError
							);
						}
					}
				}
				// Reset table tracking
				tableStart = -1;
				tableLines = [];
			}

			// Update character position (add line length + newline)
			charPos += line.length + 1;
		}

		// Check for table at end of content
		if (tableLines.length >= 2) {
			const tableContent = tableLines.join("\n");
			const rows = tableLines.length - 2;
			const headerLine = tableLines[0].trim();
			const cols = (headerLine.match(/\|/g) || []).length - 1;

			if (rows >= 0 && cols > 0) {
				const embedId = await extractedEmbedId("sheet", tableStart, tableContent);

				const embedContent = {
					type: "sheet",
					code: tableContent,
					rows: rows,
					cols: cols,
					status: "finished"
				};

				let toonContent: string;
				try {
					const { encode: toonEncode2 } = await import("@toon-format/toon");
					toonContent = toonEncode2(embedContent);
				} catch {
					toonContent = JSON.stringify(embedContent);
				}

				const textPreview = `${rows} rows × ${cols} columns`;
				const now = Date.now();

				try {
					await embedStore.put(
						`embed:${embedId}`,
						{
							embed_id: embedId,
							type: "sheets-sheet",
							status: "finished",
							content: toonContent,
							text_preview: textPreview,
							createdAt: now,
							updatedAt: now
						},
						"sheets-sheet"
					);

					extractedTableEmbeds.push({
						embed_id: embedId,
						type: "sheet",
						content: toonContent,
						text_preview: textPreview,
						status: "finished",
						rows: rows,
						cols: cols
					});

					const embedReference = `\`\`\`json\n{"type": "sheet", "embed_id": "${embedId}"}\n\`\`\``;
					tableReplacements.push({
						start: tableStart,
						end: charPos - 1, // -1 because charPos includes trailing newline
						replacement: embedReference
					});
				} catch (storeError) {
					console.error(
						`[ChatSyncService:Senders] Failed to store table embed:`,
						storeError
					);
				}
			}
		}

		// Apply table replacements in reverse order
		if (tableReplacements.length > 0) {
			tableReplacements.sort((a, b) => b.start - a.start);
			for (const { start, end, replacement } of tableReplacements) {
				processedContent =
					processedContent.slice(0, start) + replacement + processedContent.slice(end);
			}
			console.info(
				`[ChatSyncService:Senders] Extracted ${extractedTableEmbeds.length} tables from user message, replaced with embed references`
			);
		}
	}

	// Use processed content (with code blocks and tables replaced by embed references)
	const contentForServer = processedContent;
	// Team AI inference is decided from the same final content sent to the
	// transport. A mention inside extracted code/table content is ciphertext-only.
	const shouldInvokeTeamAI = !!chat?.team_id && !isIncognitoChat && isTeamAIInvocation(contentForServer ?? "");
	if (shouldInvokeTeamAI && await blockSendWithoutConfiguredAiModels(serviceInstance, message)) return;
	const getHistoryContentForServer = (msg: Message): string => {
		if (msg.message_id === message.message_id) return contentForServer ?? "";
		return typeof msg.content === "string" ? msg.content : "";
	};

	// Extract embed references from message content (now includes the newly created code embeds)
	// Embeds are referenced as JSON code blocks: ```json\n{"type": "app_skill_use", "embed_id": "..."}\n```
	const { extractEmbedReferences, loadEmbedsWithRetry } = await import("./embedResolver");
	const embedRefs = extractEmbedReferences(contentForServer).filter((ref) => ref.type !== "design-document");

	// Load embeds from EmbedStore (decrypted, ready to send as cleartext)
	interface EmbedForServer {
		embed_id: string;
		type: string;
		status?: string;
		content: string;
		text_preview?: string;
		embed_ids?: string[];
		createdAt?: number;
		updatedAt?: number;
	}
	const embeds: EmbedForServer[] = [];
	if (embedRefs.length > 0) {
		const embedIds = embedRefs.map((ref) => ref.embed_id);
		const loadedEmbeds = await loadEmbedsWithRetry(
			embedIds,
			SEND_EMBED_LOAD_RETRY_ATTEMPTS,
			SEND_EMBED_LOAD_RETRY_DELAY_MS
		);

		// CRITICAL VALIDATION: Ensure all embed references have corresponding embed data
		// If any embeds are missing, this indicates data corruption and should prevent message sending
		const loadedEmbedIds = new Set(loadedEmbeds.map((e) => e.embed_id));
		const missingEmbedIds = embedIds.filter((id) => !loadedEmbedIds.has(id));

		if (missingEmbedIds.length > 0) {
			const errorMessage = `Sorry, we can't send this message right now. Something went wrong while processing the embeds in your message. Please use the "Report Issue" button to let us know about this problem so we can help fix it.`;
			const error = new Error(errorMessage);
			console.error(
				"[ChatSyncService:Senders] ❌ BLOCKED message send due to missing embeds:",
				missingEmbedIds
			);
			promptChatErrorReportConsent({
				chatId: message.chat_id,
				source: "send-message-missing-embeds",
				error
			});
			throw error;
		}

		// Convert embeds to format expected by server (cleartext, will be encrypted server-side)
		for (const embed of loadedEmbeds) {
			embeds.push({
				embed_id: embed.embed_id,
				type: embed.type, // Decrypted type (client-side only)
				status: embed.status,
				content: embed.content, // TOON-encoded string (cleartext for server)
				text_preview: embed.text_preview,
				embed_ids: embed.embed_ids, // For composite embeds
				createdAt: embed.createdAt,
				updatedAt: embed.updatedAt
			});
		}

		console.debug("[ChatSyncService:Senders] Extracted and loaded embeds:", {
			embedRefCount: embedRefs.length,
			loadedCount: embeds.length,
			embedIds: embedIds
		});
	}

	// Personal and incognito AI turns keep their existing local history. Team
	// turns skip this potentially expensive IDB decryption entirely; explicit
	// Team invocations hydrate the authoritative transcript below.
	let messageHistory: Message[] = [];
	voiceDiagnostics.enter('saved_history');
	if (isIncognitoChat) {
		try {
			const inTab = await incognitoChatService.getMessagesForChat(message.chat_id);
			// Questions asked after this one wait for their own turn.
			const own = inTab.findIndex((one) => one.message_id === message.message_id);
			messageHistory = own < 0 ? inTab : inTab.slice(0, own + 1);
			console.debug(
				`[ChatSyncService:Senders] Loaded ${messageHistory.length} messages from incognito chat history`
			);
		} catch (error) {
			console.error(
				`[ChatSyncService:Senders] Error loading incognito chat message history:`,
				error
			);
		}
	} else {
		try {
			// Presentation-only system events (context_entry, voice_call) never reach the AI,
			// but they are server rows that advance messages_v. Decide whether history is
			// needed from the stored rows and filter afterwards: a first voice turn after a
			// "call started" event must still carry its history, or the server finds a
			// short AI cache for an existing chat and asks for an unbound legacy resend.
			messageHistory = await withoutPresentationOnlyEvents(await loadLocalSavedHistoryForSend(
				message.chat_id, chat?.team_id,
				(id) => chatDB.getMessagesForChat(id)
			));
			if (messageHistory.length > 0) {
				console.debug(
					`[ChatSyncService:Senders] Loaded ${messageHistory.length} local messages for durable saved-chat history`
				);
			}
		} catch (error) {
			console.error(
				`[ChatSyncService:Senders] Error loading saved chat message history:`,
				error
			);
		}
	}

	// Load app settings/memories metadata keys (format: "app_id-item_type")
	// This tells the server what app settings/memories exist on this device WITHOUT sending content
	// The server's preprocessor uses this to decide which settings/memories to request
	let appSettingsMemoriesMetadataKeys: string[] = [];
	voiceDiagnostics.enter('metadata_and_keys');
	if (!isIncognitoChat) {
		try {
			appSettingsMemoriesMetadataKeys = [...new Set([
				...(privacyReceipt ? personalPrivacyMetadataKeys(privacyReceipt) : []),
				...await chatDB.getAppSettingsMemoriesMetadataKeys(),
			])];
			if (appSettingsMemoriesMetadataKeys.length > 0) {
				console.debug(
					`[ChatSyncService:Senders] Loaded ${appSettingsMemoriesMetadataKeys.length} app settings/memories metadata keys`
				);
			}
		} catch (error) {
			console.error(
				`[ChatSyncService:Senders] Error loading app settings/memories metadata:`,
				error
			);
			// Continue without metadata - don't fail the message send
		}
	}

	// OTel: key management span — fetching encrypted chat key for device sync
	const keyMgmtSpan = tracer.startSpan('message.send.key_management', {
		attributes: { 'key.source': isIncognitoChat ? 'incognito-skip' : 'idb-lookup' }
	});
	// Fetch encrypted_chat_key for server storage (zero-knowledge architecture)
	// This is critical for device sync - other devices need the chat key to decrypt messages
	let encryptedChatKey: string | null = null;
	if (!isIncognitoChat) {
		encryptedChatKey = await chatDB.getEncryptedChatKey(message.chat_id);
	}
	keyMgmtSpan.end();
	let autoSpeakResponseForRequest = false;
	if (
		!isIncognitoChat &&
		chat &&
		hasAssistantSpeechPreferenceIntent(message.chat_id) &&
		!chat.encrypted_auto_speak_response &&
		// New-chat preflight atomically creates the first server metadata. Persisting
		// this preference first would make the preflight fail as existing metadata.
		// chat_message_confirmed persists the retained local intent afterward.
		!includePreflightChatMetadata
	) {
		await setAssistantSpeechPreference(message.chat_id, true);
	}
	if (!isIncognitoChat && (chat?.encrypted_auto_speak_response || hasAssistantSpeechPreferenceIntent(message.chat_id))) {
		autoSpeakResponseForRequest = await getAssistantSpeechPreference(message.chat_id);
	}

	// Phase 1 payload: ONLY fields needed for AI processing
	interface SendMessagePayload {
		model_routing_restrictions?: ModelRoutingRestrictions;
		preserve_draft?: boolean;
		protocol_version?: number;
		preflight_id?: string;
		turn_id?: string;
		recovery_public_key?: string;
		chat_key_version?: number;
		chat_id: string;
		team_id?: string;
		parent_id?: string | null;
		broadcast?: boolean;
		message: {
			message_id: string;
			role: string;
			content?: string;
			encrypted_content?: string;
			encrypted_sender_name?: string;
			team_member_mentions?: string[];
			created_at: number;
			sender_name?: string;
			orchestration_job_id?: string;
			category?: string;
			model_name?: string;
			chat_has_title?: boolean;
			current_chat_title?: string | null; // OPE-265: Decrypted title for post-processing title update evaluation
			current_chat_summary?: string | null; // Decrypted only for this request's bounded preprocessing context
			current_chat_summary_v?: number;
			current_chat_title_v?: number;
			current_chat_metadata_v?: number;
            auto_speak_response?: boolean;
            assistant_speech_lazy_dispatch?: boolean;
			voice_mode?: boolean;
			voice_call_id?: string;
			voice_turn_id?: string;
			voice_heard_boundary?: Message["voice_heard_boundary"];
			assistant_response_source_revision?: number;
		};
		encrypted_chat_key?: string | null; // CRITICAL: Include key for device sync broadcast
		is_incognito?: boolean;
		ui_language?: string;
		embeds?: EmbedForServer[];
		message_history?: Message[];
		encrypted_suggestion_to_delete?: string | null;
		app_settings_memories_metadata?: string[]; // Format: ["code-preferred_technologies", "travel-trips", ...]
		connected_account_directory?: PreparedConnectedAccountSendContext["directory"];
		connected_account_token_refs?: PreparedConnectedAccountSendContext["tokenRefs"];
		mentioned_settings_memories_cleartext?: Record<string, unknown[]>; // Cleartext for @memory/@memory-entry mentions so backend does not re-request
		focus_phase_state?: Record<string, unknown>;
		active_focus_id?: string | null; // Plaintext focus mode ID for AI processing (decrypted from E2E encrypted field)
		project_focus_candidates?: ProjectFocusRoutingCandidate[];
		custom_memory_documents?: Array<Record<string, unknown>>;
		/** Metadata only: {id,title,when_to_use,load_mode,source}; mention_only/out-of-window memories excluded. */
		memory_catalog?: Array<Record<string, unknown>>;
		project_focus_catalog?: Array<Record<string, unknown>>;
		project_focus_documents?: Array<Record<string, unknown>>;
		project_context_documents?: Array<Record<string, unknown>>;
		related_task_candidates?: Array<Record<string, unknown>>;
		accepted_plan_context?: import('./acceptedPlanContext').AcceptedPlanContext;
		team_ai_invocation?: {
			history: Array<{
				role: Message["role"];
				content: string;
				sender_name?: string;
				created_at: number;
			}>;
		};
		test_mock_marker?: string;
	}
	const { userProfile: routingProfileStore } = await import("../stores/userProfile");
	let payload: SendMessagePayload = {
		model_routing_restrictions: RUST_SEND_PREP_BUILD
			? await (await import("./rustCore/send/rustRoutingRestrictions")).rustModelRoutingRestrictionsForTurn(get(routingProfileStore))
			: modelRoutingRestrictionsForTurn(get(routingProfileStore)),
		...(message.preserve_draft === true ? { preserve_draft: true } : {}),
		chat_id: message.chat_id,
		parent_id: chat?.parent_id || null,
		// The interface language the user reads; Automatic mode never rewrites the
		// account language, so chat titles and summaries follow this instead.
		ui_language: get(locale) || undefined,
		broadcast: ((message as unknown) as Record<string, unknown>).broadcast as boolean || false,
		message: {
			message_id: message.message_id,
			role: message.role,
			// Use processed content (code blocks replaced with embed references)
			// This allows server to build AI context with embed references
			content: contentForServer,
			created_at: message.created_at,
			sender_name: message.sender_name, // Include for cache but not critical for AI
			...(message.orchestration_job_id ? { orchestration_job_id: message.orchestration_job_id } : {}),
			chat_has_title: chatHasTitle, // ZERO-KNOWLEDGE: Send true if chat already has a title (title_v > 0), false if new
			current_chat_title_v: chat?.title_v || 0,
			current_chat_metadata_v: chat?.metadata_v ?? chat?.title_v ?? 0,
			...(autoSpeakResponseForRequest ? {
				auto_speak_response: true,
				assistant_speech_lazy_dispatch: true,
				assistant_response_source_revision: 1,
			} : {}),
			...(message.voice_mode && message.voice_call_id && message.voice_turn_id ? {
				voice_mode: true, voice_call_id: message.voice_call_id, voice_turn_id: message.voice_turn_id,
				...(message.voice_heard_boundary ? { voice_heard_boundary: message.voice_heard_boundary } : {}),
				auto_speak_response: true, assistant_speech_lazy_dispatch: false,
				assistant_response_source_revision: 1,
			} : {})
			// NO category or encrypted fields - those go to Phase 2
			// message_history is attached at top-level below when local history exists.
		},
		encrypted_chat_key: encryptedChatKey, // Include the key for device sync broadcast
		is_incognito: isIncognitoChat // Flag for backend to skip persistence
	};

	if (!isIncognitoChat) {
		try {
			const { personalDocumentMemoryEntries } = await import('./ruleDocumentService');
			if ((await personalDocumentMemoryEntries()).length && !appSettingsMemoriesMetadataKeys.includes('openmates-memories')) {
				appSettingsMemoriesMetadataKeys.push('openmates-memories');
			}
		} catch { /* Unavailable private documents grant no access. */ }
	}

	// Include app settings/memories metadata (keys only, no content)
	// Server preprocessor uses this to know what data exists and decide what to request
	if (appSettingsMemoriesMetadataKeys.length > 0) {
		payload.app_settings_memories_metadata = appSettingsMemoriesMetadataKeys;
		console.debug(
			"[ChatSyncService:Senders] Including app settings/memories metadata:",
			appSettingsMemoriesMetadataKeys
		);
	}
	if (connectedAccountContext?.directory?.length) {
		assertNoConnectedAccountSecretLeak(connectedAccountContext.directory);
		payload.connected_account_directory = connectedAccountContext.directory;
	}
	if (connectedAccountContext?.tokenRefs?.length) {
		assertNoConnectedAccountSecretLeak(connectedAccountContext.tokenRefs);
		payload.connected_account_token_refs = connectedAccountContext.tokenRefs;
	}

	// Keep the captured message chat as the context target. The visible route can
	// change during a personal send or when a new chat receives its persisted ID.
	const sendContextStillCurrent = () => {
		const activeChatId = activeChatStore.get();
		if (newLocalChat && activeChatId === message.chat_id) newChatActivated = true;
		return isSendContextCurrent({
			capturedWorkspaceIdentity: sendWorkspaceIdentity,
			currentWorkspaceIdentity: getWorkspaceCacheIdentity(),
			authenticated: get(authStore).isAuthenticated,
			capturedTeamEpoch: sendTeamContext.epoch,
			currentTeamEpoch: getActiveTeamContextSnapshot().epoch,
			capturedTeamId: sendTeamContext.teamId,
			chatTeamId: chat?.team_id,
			messageChatId: message.chat_id,
			initialActiveChatId: sendActiveChatId,
			activeChatId,
			newLocalChat: !!newLocalChat,
			newChatActivated,
		});
	};
	const routingMetadata = !isIncognitoChat
		? (async () => {
			try {
				// Names are transient routing data. Instructions and file content are
				// loaded only after a confirmed Project focus activation.
				const candidates = await collectProjectFocusRoutingCandidates(
					await listProjects({ teamId: chat?.team_id }), chat?.team_id, contentForServer,
				);
				if (sendContextStillCurrent()) payload.project_focus_candidates = candidates;
			} catch (error) {
				console.warn("[ChatSyncService:Senders] Project routing metadata unavailable", error);
			}
		})()
		: Promise.resolve();
	const privateContext = !isIncognitoChat && contentForServer ? (async () => {
		// Each Project collector checks authoritative activation before metadata or
		// private-body reads. Selection never grants access to another Project.
		const context = await import('./agenticProjectContextService');
		const { collectCustomRuleDocuments } = await import('./ruleDocumentService');
		const { collectRelatedTaskSnapshots } = await import('./relatedTaskContext');
		const { collectAcceptedPlanContext } = await import('./acceptedPlanContext');
		if (!sendContextStillCurrent()) return;
		// This send's four initial focus checks ask the same owner/Team/chat question.
		// Share only the in-flight read; later freshness checks remain independent.
		const sharedInitialFocus = getActiveProjectFocus(message.chat_id);
		// A collector may return early after an ownership change without awaiting
		// the shared read. Observe rejection while preserving it for each consumer.
		void sharedInitialFocus.catch(() => {});
		const initialFocus = async () => {
			const focus = await sharedInitialFocus;
			return sendContextStillCurrent() ? focus : null;
		};
		const collected = await Promise.allSettled([
			collectCustomRuleDocuments({ chatId: message.chat_id, initialFocus }),
			context.collectProjectFocusCatalog({ chatId: message.chat_id, initialFocus }),
			context.collectPrivateFocusForRequest({ chatId: message.chat_id, text: contentForServer, initialFocus }),
			context.collectProjectReferenceDocuments({ chatId: message.chat_id, text: contentForServer, initialFocus }),
			collectRelatedTaskSnapshots(chat?.team_id, message.chat_id),
			collectAcceptedPlanContext({ chatId: message.chat_id, teamId: chat?.team_id }),
		]);
		if (!sendContextStillCurrent()) return;
		const fields = ['custom_memory_documents', 'project_focus_catalog', 'project_focus_documents',
			'project_context_documents', 'related_task_candidates'] as const;
		for (let index = 0; index < fields.length; index++) {
			const result = collected[index];
			if (result.status === 'fulfilled' && Array.isArray(result.value) && result.value.length) {
				payload[fields[index]] = result.value as unknown as Array<Record<string, unknown>>;
			}
		}
		if (collected[0].status === 'rejected') {
			console.warn('[ChatSyncService:Senders] Project Memories unavailable for this send', collected[0].reason);
		}
		const projectMemoryDocs = collected[0].status === 'fulfilled' ? collected[0].value : [];
		const memoryCatalog = await collectMemoryCatalogForSend(projectMemoryDocs);
		if (!sendContextStillCurrent()) return;
		if (memoryCatalog.length) payload.memory_catalog = memoryCatalog as unknown as Array<Record<string, unknown>>;
		const acceptedPlan = collected[fields.length];
		if (acceptedPlan.status === 'fulfilled' && acceptedPlan.value) {
			payload.accepted_plan_context = acceptedPlan.value as import('./acceptedPlanContext').AcceptedPlanContext;
		}
	})() : Promise.resolve();
	voiceDiagnostics.enter('private_context');
	await Promise.all([routingMetadata, privateContext]);
	// When user mentioned @memory or @memory-entry in the message, send cleartext so the backend
	// can use it and not request that category again during this request
	if (!isIncognitoChat && contentForServer) {
		try {
			const { extractMentionedSettingsMemoriesCleartext } = await import(
				"./mentionedSettingsMemoriesCleartext"
			);
			const mentionedCleartext =
				await extractMentionedSettingsMemoriesCleartext(contentForServer);
			const keys = Object.keys(mentionedCleartext);
			if (keys.length > 0) {
				payload.mentioned_settings_memories_cleartext = mentionedCleartext;
				console.debug(
					"[ChatSyncService:Senders] Including mentioned settings/memories cleartext for keys:",
					keys
				);
			}
		} catch (err) {
			console.warn(
				"[ChatSyncService:Senders] Failed to extract mentioned settings/memories cleartext (non-fatal):",
				err
			);
		}
	}

	// Include active focus mode ID for AI processing (if focus mode is active)
	// The client is the only entity that can decrypt encrypted_active_focus_id (E2E encrypted),
	// so we decrypt it here and send the plaintext focus_id to the server for AI context.
	if (!isIncognitoChat && chat?.encrypted_active_focus_id) {
		try {
			const chatKey = await chatKeyManager.getKey(message.chat_id);
			if (chatKey) {
				const activeFocusId = await decryptWithChatKey(
					chat.encrypted_active_focus_id,
					chatKey
				);
				if (activeFocusId && !isProjectFocusId(activeFocusId)) {
					payload.active_focus_id = activeFocusId;
					console.debug(
						"[ChatSyncService:Senders] Including active_focus_id for AI processing:",
						activeFocusId
					);
				}
			}
		} catch (e) {
			console.warn(
				"[ChatSyncService:Senders] Failed to decrypt active_focus_id, AI will use default focus:",
				e
			);
		}
	}

	if (!isIncognitoChat && chat?.encrypted_focus_phase_state) {
		const chatKey = await chatKeyManager.getKey(message.chat_id);
		if (chatKey) {
			const phaseText = await decryptWithChatKey(chat.encrypted_focus_phase_state, chatKey);
			if (phaseText) payload.focus_phase_state = JSON.parse(phaseText);
		}
	}

	// OPE-265: Send the current decrypted chat title to the backend so post-processing
	// can evaluate whether the title still fits the conversation after topic drift.
	if (!isIncognitoChat && chatHasTitle && chat?.encrypted_title) {
		try {
			const chatKey = await chatKeyManager.getKey(message.chat_id);
			if (chatKey) {
				const currentTitle = await decryptWithChatKey(
					chat.encrypted_title,
					chatKey
				);
				if (currentTitle) {
					payload.message.current_chat_title = currentTitle;
				}
			}
		} catch (e) {
			console.warn(
				"[ChatSyncService:Senders] Failed to decrypt chat title for post-processing title evaluation:",
				e
			);
		}
	}

	// The summary is already client-encrypted at rest. Send its plaintext only in this
	// authorized inference request so preprocessing can avoid replaying the full chat.
	if (!isIncognitoChat && chat?.encrypted_chat_summary) {
		try {
			const chatKey = await chatKeyManager.getKey(message.chat_id);
			if (chatKey) {
				const currentSummary = await decryptWithChatKey(
					chat.encrypted_chat_summary,
					chatKey
				);
				if (currentSummary) {
					payload.message.current_chat_summary = currentSummary;
					payload.message.current_chat_summary_v = chat.metadata_v ?? chat.title_v ?? 0;
				}
			}
		} catch (e) {
			console.warn(
				"[ChatSyncService:Senders] Failed to decrypt chat summary for bounded preprocessing:",
				e
			);
		}
	}

	// For incognito chats, include full message history (no server-side caching)
	voiceDiagnostics.enter('history_projection');
	if (isIncognitoChat && messageHistory.length > 0) {
		payload.message_history = await Promise.all(
			messageHistory.map(async (msg) =>
				({
					message_id: msg.message_id,
					role: msg.role,
					content: getHistoryContentForServer(msg),
					created_at: msg.created_at,
					sender_name: msg.sender_name,
					category: await resolveHistoryCategoryForInference(msg, true)
				}) as Message
			)
		);
		console.debug(
			`[ChatSyncService:Senders] Including full message history for incognito chat: ${messageHistory.length} messages`
		);
	}

	// For saved chats with local history, include full message history in the
	// original inference request. This lets the server rebuild a cold AI cache
	// without asking the client to resend after preflight has committed the user row.
	if (!isIncognitoChat && messageHistory.length > 0) {
		let historyChatKey: Uint8Array | null = null;
		try {
			historyChatKey = await chatKeyManager.getKey(message.chat_id);
		} catch (error) {
			console.warn(
				"[ChatSyncService:Senders] Failed to load chat key for history categories:",
				error
			);
		}
		payload.message_history = await Promise.all(
			messageHistory.map(async (msg) =>
				({
					message_id: msg.message_id,
					chat_id: message.chat_id,
					role: msg.role,
					content: getHistoryContentForServer(msg),
					encrypted_content: msg.encrypted_content,
					encrypted_sender_name: msg.encrypted_sender_name,
					encrypted_category: msg.encrypted_category,
					encrypted_model_name: msg.encrypted_model_name,
					encrypted_pii_mappings: msg.encrypted_pii_mappings,
					created_at: msg.created_at,
					sender_name: msg.sender_name,
					category: await resolveHistoryCategoryForInference(
						msg,
						false,
						historyChatKey
							? (encryptedCategory) => decryptWithChatKey(encryptedCategory, historyChatKey)
							: undefined
					)
				}) as Message
			)
		);

		console.info(
			`[ChatSyncService:Senders] Including full saved-chat history for ${message.chat_id}: ${messageHistory.length} messages`
		);
	}

	let pendingBundleConfirmationIdentity: MessageEmbedBundleIdentity | null = null;
	voiceDiagnostics.enter('embed_storage');
	// Include embeds if any were found in the message
	if (embeds.length > 0) {
		payload.embeds = embeds; // Send embeds as cleartext (server will encrypt for cache)
		console.debug(
			"[ChatSyncService:Senders] Including embeds with message:",
			embeds.length
		);

		// OTel: encrypt span — client-side embed encryption for Directus storage
		const encryptSpan = tracer.startSpan('message.send.encrypt', {
			attributes: { 'encrypt.embed_count': String(embeds.length) }
		});
		// ARCHITECTURE FIX: Also include client-encrypted embeds for direct Directus storage
		// This avoids round-trip WebSocket calls (send_embed_data → store_embed).
		// The client already has the embed data and encryption keys, so we encrypt before sending.
		// Server stores the encrypted embeds directly in Directus without decrypting.
		// Skip for incognito chats (no persistence).
		if (!isIncognitoChat) {
			try {
				const { computeSHA256 } = await import("../message_parsing/utils");
				const { embedStore } = await import("./embedStore");
				const { userDB } = await import("./userDB");

				// Hash IDs for zero-knowledge storage
				const hashedChatId = await computeSHA256(message.chat_id);
				const hashedMessageId = await computeSHA256(message.message_id);

				// New chats may not have copied the owner ID onto the chat row yet.
				const userId = requireEmbedOwnerId(
					chat?.user_id,
					(await userDB.getUserProfile())?.user_id
				);
				const hashedUserId = await computeSHA256(userId);

				// Get chat key for wrapping embed keys — must be available by the time we send
				const chatKey =
					chatKeyManager.getKeySync(message.chat_id) ||
					(await chatKeyManager.getKey(message.chat_id));
				if (!chatKey) {
					throw new Error(`Saved chat ${message.chat_id} has no chat key for required embed storage.`);
				}
				const chatKeySafeForEmbedStorage = await ensureChatKeySafeForWrite(
					message.chat_id,
					chatKey,
					"direct message embed storage"
				);
				if (!chatKeySafeForEmbedStorage) {
					throw new Error(`Saved chat ${message.chat_id} has no safe chat key for required embed storage.`);
				}

				// A reused canonical reference stays in the AI context, but must not
				// overwrite an embed head that may have advanced since local hydration.
				const canonicalEmbedIds = new Set<string>();
				const referencedIds = [...new Set(embeds.map((embed) => embed.embed_id))];
				if (referencedIds.some((id) => !id || id.length > 128)) {
					throw new Error("Message embed reference has an invalid embed ID.");
				}
				for (let offset = 0; offset < referencedIds.length; offset += 20) {
					const selectedIds = referencedIds.slice(offset, offset + 20);
					const body = JSON.stringify({ embed_ids: selectedIds });
					if (new TextEncoder().encode(body).byteLength > 4096) {
						throw new Error("Message embed availability request exceeds its byte limit.");
					}
					const query = chat?.team_id ? `?team_id=${encodeURIComponent(chat.team_id)}` : "";
					const response = await fetch(getApiEndpoint(
						`/v1/embeds/chats/${encodeURIComponent(message.chat_id)}/references/availability${query}`
					), {
						method: "POST", credentials: "include",
						headers: { "Content-Type": "application/json" }, body,
					});
					if (!response.ok) throw new Error(`Message embed availability lookup failed (${response.status}).`);
					const page = await response.json() as {
						results?: Array<{ embed_id?: string; state?: string }>;
					};
					if (!Array.isArray(page.results) || page.results.length !== selectedIds.length) {
						throw new Error("Message embed availability result is incomplete.");
					}
					for (let index = 0; index < selectedIds.length; index++) {
						const result = page.results[index];
						if (result?.embed_id !== selectedIds[index]) {
							throw new Error("Message embed availability result changed identity.");
						}
						if (result.state === "ready") canonicalEmbedIds.add(selectedIds[index]);
						else if (result.state === "unusable") {
							throw new Error(`Canonical embed ${selectedIds[index]} has no usable key for this chat.`);
						} else if (result.state !== "missing") {
							throw new Error("Message embed availability result has an unknown state.");
						}
					}
				}

				const bundleIdentity: MessageEmbedBundleIdentity = {
					accountId: userId, chatId: message.chat_id, messageId: message.message_id,
					chatKey, embeds,
				};
				const savedSnapshot = await readPendingMessageEmbedBundle(message.chat_id, message.message_id);
				let proposedSnapshot: string | null = null;
				await retainOrReuseEncryptedMessageEmbedBundle(bundleIdentity, async () => {
					// Prepare encrypted embeds for Directus storage
					// IMPORTANT: Use snake_case for Directus fields (created_at, updated_at)
					// and Unix timestamps in SECONDS (not milliseconds)
					const encryptedEmbeds: EncryptedEmbedForDirectus[] = [];

					for (const embed of embeds) {
						if (canonicalEmbedIds.has(embed.embed_id) ||
							encryptedEmbeds.some((entry) => entry.embed_id === embed.embed_id)) continue;
						try {
							// CRITICAL LOGGING: Track embed_keys generation for debugging
							console.info(
								`[ChatSyncService:Senders] Processing embed for Directus storage:`,
								{
									embed_id: embed.embed_id,
									type: embed.type,
									hasContent: !!embed.content,
									contentLength: embed.content?.length || 0
								}
							);

							// Validate embed has required fields
							if (!embed.embed_id) {
								throw new Error("Message embed is missing embed_id.");
							}
							if (!embed.content) {
								throw new Error(`Message embed ${embed.embed_id} has no content.`);
							}

							// Derive embed key deterministically from chat key — all tabs produce the same result.
							// This prevents multi-tab race conditions where different tabs generate different
							// random keys for the same embed (causing permanent key/content mismatch on reload).
							const embedKey = await deriveEmbedKeyFromChatKey(chatKey, embed.embed_id);
							const hashedEmbedId = await computeSHA256(embed.embed_id);

							// Encrypt embed data with the embed key
							const encryptedContent = await encryptWithEmbedKey(
								embed.content,
								embedKey
							);
							const encryptedType = await encryptWithEmbedKey(embed.type, embedKey);
							let encryptedTextPreview: string | undefined;
							if (embed.text_preview) {
								encryptedTextPreview = await encryptWithEmbedKey(
									embed.text_preview,
									embedKey
								);
							}

							// Wrap embed key for storage (master + chat wrapped versions)
							// Master: AES(embed_key, master_key) - for owner's cross-chat access
							// Chat: AES(embed_key, chat_key) - for shared chat access
							const wrappedWithMaster = await wrapEmbedKeyWithMasterKey(embedKey);
							const wrappedWithChat = await wrapEmbedKeyWithChatKey(
								embedKey,
								chatKey
							);

							if (!wrappedWithMaster || !wrappedWithChat) {
								throw new Error(`Message embed ${embed.embed_id} has no durable master and chat key wrappers.`);
							}

							console.info(
								`[ChatSyncService:Senders] ✅ Successfully wrapped embed key for ${embed.embed_id}:`,
								{
									hashedEmbedId: hashedEmbedId.substring(0, 16) + "...",
									masterKeyLength: wrappedWithMaster?.length || 0,
									chatKeyLength: wrappedWithChat?.length || 0
								}
							);

							// CRITICAL FIX: Use Unix timestamp in SECONDS (not milliseconds!)
							// The database field is an INTEGER which can't hold milliseconds (13 digits)
							// Milliseconds would cause "VALUE_OUT_OF_RANGE" error in Directus
							const nowSeconds = Math.floor(Date.now() / 1000);

							// Prepare embed keys for storage
							const embedKeys: EncryptedEmbedForDirectus["embed_keys"] = [
								{
									hashed_embed_id: hashedEmbedId,
									key_type: "master",
									hashed_chat_id: null, // Master key wrapper has no chat association
									encrypted_embed_key: wrappedWithMaster,
									hashed_user_id: hashedUserId,
									created_at: nowSeconds // Unix timestamp in seconds
								},
								{
									hashed_embed_id: hashedEmbedId,
									key_type: "chat",
									hashed_chat_id: hashedChatId,
									encrypted_embed_key: wrappedWithChat,
									hashed_user_id: hashedUserId,
									created_at: nowSeconds // Unix timestamp in seconds
								}
							];

							// Log embed_keys that will be stored
							console.info(
								`[ChatSyncService:Senders] 🔑 Created ${embedKeys.length} embed_keys for ${embed.embed_id}:`,
								{
									hashedEmbedId: hashedEmbedId.substring(0, 16) + "...",
									keyTypes: embedKeys.map((k) => k.key_type),
									hashedChatId: hashedChatId.substring(0, 16) + "..."
								}
							);

							const encryptedEmbed = {
								embed_id: embed.embed_id,
								encrypted_type: encryptedType,
								encrypted_content: encryptedContent,
								encrypted_text_preview: encryptedTextPreview,
								status: embed.status || "finished",
								hashed_chat_id: hashedChatId,
								hashed_message_id: hashedMessageId,
								hashed_user_id: hashedUserId,
								embed_ids: embed.embed_ids,
								// CRITICAL: Use snake_case for Directus fields and normalized Unix seconds
								created_at: embed.createdAt
									? normalizeToUnixSeconds(embed.createdAt, nowSeconds)
									: nowSeconds,
								updated_at: embed.updatedAt
									? normalizeToUnixSeconds(embed.updatedAt, nowSeconds)
									: nowSeconds,
								embed_keys: embedKeys
							};
							encryptedEmbeds.push(encryptedEmbed);

							console.info(
								`[ChatSyncService:Senders] ✅ Encrypted embed ${embed.embed_id} for Directus storage with ${embedKeys.length} keys`
							);
						} catch (embedError) {
							console.error(
								`[ChatSyncService:Senders] Error encrypting embed ${embed.embed_id}:`,
								embedError
							);
							throw embedError;
						}
					}
					return encryptedEmbeds;
				}, {
					getItem: () => savedSnapshot,
					setItem: (_key, value) => { proposedSnapshot = value; },
				});
				const durableSnapshot = await commitPendingMessageEmbedBundle(
					message.chat_id, message.message_id, proposedSnapshot ?? savedSnapshot ?? ""
				);
				const retainedEmbeds = await retainOrReuseEncryptedMessageEmbedBundle(
					bundleIdentity,
					async () => { throw new Error("Committed message embed bundle was lost."); },
					{ getItem: () => durableSnapshot, setItem: () => { throw new Error("Committed message embed bundle was lost."); } },
				);
				const encryptedEmbeds = selectRequiredMessageEmbedEntries(
					embeds, retainedEmbeds, canonicalEmbedIds
				);
				// The raw editor fence can disappear after message reconciliation.
				// Commit both existing wrappers before replacing the local embed's
				// master-encrypted source with its canonical encrypted head.
				await persistRetainedMessageEmbedKeys(encryptedEmbeds, embedStore);
				for (const encryptedEmbed of encryptedEmbeds) {
					const source = embeds.find((embed) => embed.embed_id === encryptedEmbed.embed_id);
					if (!source) throw new Error("Prepared embed plaintext metadata was lost.");
					const embedKey = await deriveEmbedKeyFromChatKey(chatKey, encryptedEmbed.embed_id);
					embedStore.setEmbedKeyInCache(encryptedEmbed.embed_id, embedKey, hashedChatId);
					embedStore.setEmbedKeyInCache(encryptedEmbed.embed_id, embedKey, undefined);
					await embedStore.putEncrypted(
						`embed:${encryptedEmbed.embed_id}`, { ...encryptedEmbed },
						source.type as EmbedType, source.content
					);
				}
				await verifyRetainedMessageEmbedHeads(encryptedEmbeds);
				if (encryptedEmbeds.length > 0) pendingBundleConfirmationIdentity = bundleIdentity;

				// Add encrypted embeds to payload for direct Directus storage.
				if (encryptedEmbeds.length > 0) {
					(
						payload as SendMessagePayload & {
							encrypted_embeds?: EncryptedEmbedForDirectus[];
						}
					).encrypted_embeds = encryptedEmbeds;
					console.info(
						`[ChatSyncService:Senders] Including ${encryptedEmbeds.length} client-encrypted embeds for direct Directus storage`
					);
				}
			} catch (encryptError) {
				console.error(
					"[ChatSyncService:Senders] Error preparing encrypted embeds:",
					encryptError
				);
				// The optimistic row already exists. A failed availability check or
				// encryption step must leave it retryable, with its ciphertext intact.
				await updateMessageStatusForSendRetry(serviceInstance, message, "failed");
				encryptSpan.end();
				throw encryptError;
			}
		}
		encryptSpan.end();
	}

	// Include encrypted suggestion for deletion if user clicked a new chat suggestion
	if (encryptedSuggestionToDelete) {
		payload.encrypted_suggestion_to_delete = encryptedSuggestionToDelete;
		console.debug(
			"[ChatSyncService:Senders] Including encrypted suggestion for server deletion"
		);
	}
	if (typeof testMockMarker === 'string' && testMockMarker.trim().length > 0) {
		payload.test_mock_marker = testMockMarker;
	}

	console.debug(
		"[ChatSyncService:Senders] Phase 1: Sending plaintext-only message for AI processing:",
		{
			messageId: message.message_id,
			chatId: message.chat_id,
			hasPlaintextContent: !!message.content,
			chatHasTitle: chatHasTitle,
			titleV: chat?.title_v,
			messagesV: chat?.messages_v
		}
	);

	if (chat?.team_id && !isIncognitoChat) {
		// Preview upload is optional and bounded. Failure leaves a content-free
		// notification; it never prevents the encrypted message from being sent.
		await stageTeamNotificationPreview({
			teamId: chat.team_id,
			chatId: message.chat_id,
			messageId: message.message_id,
			content: message.content ?? "",
			title: typeof payload.message.current_chat_title === "string" ? payload.message.current_chat_title : undefined,
		});
	}

	if (!isIncognitoChat) {
		voiceDiagnostics.enter('preflight_key');
		if (!encryptedChatKey) {
			throw new Error(`Saved chat ${message.chat_id} has no encrypted chat key for durable preflight.`);
		}
		const chatKey =
			chatKeyManager.getKeySync(message.chat_id) ||
			(await chatKeyManager.getKey(message.chat_id));
		if (!chatKey || !(await ensureChatKeySafeForWrite(message.chat_id, chatKey, "chat turn preflight"))) {
			throw new Error(`Saved chat ${message.chat_id} has no safe chat key for durable preflight.`);
		}
		let turnId = privacyReceipt?.turnId ?? generateUUID();
		voiceDiagnostics.enter('preflight_ciphertext');
		const recoveryKeypair = await deriveChatCompletionRecoveryKeypair(
			encodeBase64Url(chatKey),
			message.chat_id,
			CHAT_RECOVERY_KEY_VERSION
		);
		// The canonical user row must encrypt the same markdown that inference
		// receives. Code/table extraction replaces source blocks with embed refs;
		// encrypting the original editor markdown leaves the saved transcript
		// unable to render its otherwise durable encrypted embed after reload.
		const encryptedFields = await chatDB.getEncryptedFields(
			canonicalUserMessageForSend(message, contentForServer), message.chat_id
		);
		if (!encryptedFields.encrypted_content) {
			throw new Error("Durable chat preflight requires encrypted user content.");
		}
		Object.assign(payload, {
			turn_id: turnId,
			recovery_public_key: recoveryKeypair.publicKey,
			chat_key_version: CHAT_RECOVERY_KEY_VERSION
		});
		let preflightInferenceRequest: SendMessagePayload = payload;
		if (chat?.team_id) {
			// A bounded IDB window cannot prove complete Team history after a cold
			// sync or page eviction. Hydrate authorized ciphertext only on invocation.
			if (shouldInvokeTeamAI) {
				assertTeamSendScope();
				// The initial Team chat exists only in IDB until preflight commits it.
				// A draft shell follows the same path. Never treat a later 404 as
				// empty history, even when its local cache is bounded or evicted.
				const allowMissingInitialChat = newLocalChat === true
					&& chat.messages_v === 1
					&& await chatDB.getMessageCountForChat(message.chat_id) === 1
					&& !!(await chatDB.getMessage(message.message_id));
				assertTeamSendScope();
				messageHistory = await loadTeamAIHistory({
					chatId: message.chat_id, teamId: chat.team_id,
					currentMessageId: message.message_id, chatKey,
					assertScope: assertTeamSendScope,
					allowMissingInitialChat,
				});
				const localTeamHistory = await chatDB.getMessagesForChat(message.chat_id);
				assertTeamSendScope();
				assertNoOmittedTeamTurns(localTeamHistory, messageHistory, message.message_id);
			}
			const teamTransport = buildTeamMessageTransport({
				message,
				content: contentForServer,
				invokeAI: shouldInvokeTeamAI,
				encryptedContent: encryptedFields.encrypted_content,
				encryptedSenderName: encryptedFields.encrypted_sender_name,
				encryptedPIIMappings: encryptedFields.encrypted_pii_mappings,
				history: messageHistory.map((historyMessage) => ({
					...historyMessage,
					content: getHistoryContentForServer(historyMessage)
				}))
			});
			payload.team_id = chat.team_id;
			payload.message = teamTransport.message;
			delete payload.message_history;
			delete payload.mentioned_settings_memories_cleartext;
			delete payload.app_settings_memories_metadata;
			delete payload.connected_account_directory;
			delete payload.connected_account_token_refs;
			if (!shouldInvokeTeamAI) {
				delete payload.model_routing_restrictions;
				delete payload.embeds;
				delete payload.active_focus_id;
			}
			if (shouldInvokeTeamAI) {
				assertTeamSendScope();
				payload.team_ai_invocation = teamTransport.teamAIInvocation;
				preflightInferenceRequest = {
					...payload,
					message_history: teamTransport.teamAIInvocation?.history as Message[]
				};
			}
		}
		let preflightPayload: Record<string, unknown> = {
			protocol_version: CHAT_RECOVERY_PROTOCOL_VERSION,
			chat_id: message.chat_id,
			turn_id: turnId,
			message_id: message.message_id,
			chat_key_version: CHAT_RECOVERY_KEY_VERSION,
			encrypted_chat_key: encryptedChatKey,
			recovery_public_key: recoveryKeypair.publicKey,
			// The local user row is saved before this sender runs, so messages_v is
			// already one ahead of the server version the atomic preflight expects.
			expected_messages_v: predecessorVersion ?? preflightExpectedMessagesVersion(chat?.messages_v),
			encrypted_user_message: {
				client_message_id: message.message_id,
				chat_id: message.chat_id,
				role: "user",
				encrypted_content: encryptedFields.encrypted_content,
				encrypted_sender_name: encryptedFields.encrypted_sender_name,
				encrypted_pii_mappings: encryptedFields.encrypted_pii_mappings,
				created_at: message.created_at,
				updated_at: message.created_at
			},
			inference_request: preflightInferenceRequest
		};
		applyTeamPreflightScope(preflightPayload, chat?.team_id);
		if (includePreflightChatMetadata) {
			preflightPayload.encrypted_chat_metadata = {
				encrypted_title: chat?.encrypted_title ?? (await encryptWithChatKey("", chatKey)),
				encrypted_chat_key: encryptedChatKey,
				created_at: chat?.created_at ?? message.created_at,
				updated_at: chat?.updated_at ?? message.created_at
			};
		}

		// The commitment covers the exact inference payload. Inject tracing before
		// preflight and never mutate that payload between acknowledgement and send.
		injectTraceparent(payload as unknown as Record<string, unknown>);
		if (chat?.team_id && !shouldInvokeTeamAI) {
			try {
				const { userDB } = await import("./userDB");
				const accountId = (await userDB.getUserProfile())?.user_id;
				if (!accountId) throw new Error("Ordinary Team preflight requires an authenticated account.");
				preflightPayload = await retainOrReuseOrdinaryTeamPreflight({
					accountId, teamId: chat.team_id, chatId: message.chat_id,
					messageId: message.message_id, role: message.role, createdAt: message.created_at,
					content: contentForServer, senderName: message.sender_name,
					chatKey, encryptedChatKey,
				}, preflightPayload);
				payload = preflightPayload.inference_request as SendMessagePayload;
				turnId = preflightPayload.turn_id as string;
				watchOrdinaryTeamConfirmation(message.chat_id, message.message_id);
			} catch (error) {
				await updateMessageStatusForSendRetry(serviceInstance, message, "failed");
				throw error;
			}
		}
		if (!chat?.team_id || shouldInvokeTeamAI) {
			try {
				voiceDiagnostics.enter('preflight_journal');
				if (shouldInvokeTeamAI) assertTeamSendScope();
				const { userDB } = await import("./userDB");
				const accountId = (await userDB.getUserProfile())?.user_id;
				if (!accountId) throw new Error("Durable turn preflight requires an authenticated account.");
				const retained = await retainOrReuseDurableTurnPreflight({
					accountId, chatId: message.chat_id, messageId: message.message_id,
					createdAt: message.created_at, finalContent: contentForServer,
					chatKey, encryptedChatKey, recoveryPublicKey: recoveryKeypair.publicKey,
				}, preflightPayload, {
					read: () => readPendingMessageJournal(message.chat_id, message.message_id, MESSAGE_TURN_PREFLIGHT_FIELD),
					commit: (candidate) => commitPendingMessageJournal(
						message.chat_id, message.message_id, MESSAGE_TURN_PREFLIGHT_FIELD, candidate
					),
				});
				preflightPayload = retained.payload;
				if (usesPersonalRecovery && predecessorVersion !== null &&
					preflightPayload.expected_messages_v !== predecessorVersion) {
					throw new Error('Retained encrypted turn preflight has a stale canonical version.');
				}
				payload = preflightPayload.inference_request as SendMessagePayload;
				turnId = preflightPayload.turn_id as string;
				if (usesPersonalRecovery) {
					bindPersonalChatTurn(personalTurn, turnId);
					initialChatHistoryGate.bind(message.chat_id, message.message_id, turnId);
				}
				const admissionCompleted = watchDurableTurnPreflightConfirmation(
					message.chat_id, message.message_id,
					Number(preflightPayload.expected_messages_v) + 1,
				);
				holdAdmissionUntil?.(admissionCompleted);
				if (RUST_SEND_PREP_BUILD) {
					// A turn the server already answered or refused for good must leave
					// the reconnect retry, or every reload resends it (Task 361c8696).
					const retainedTurnId = turnId;
					const { watchRetainedTurnOutcome } = await import("./rustCore/send/rustTurnOutcomeWatch");
					watchRetainedTurnOutcome({
						chatId: message.chat_id, messageId: message.message_id, turnId: retainedTurnId,
						settled: admissionCompleted, events: webSocketService,
						end: async (outcome) => {
							await clearTurnJournals(message.chat_id, message.message_id);
							await updateMessageStatusForSendRetry(serviceInstance, message, outcome === "finished" ? "synced" : "failed");
						},
					});
				}
				if (usesPersonalRecovery) {
					// The versioned confirmation commits this user row at expected+1: a
					// follow-up may be admitted at once and waits server-side as Queued
					// (feature.chat-queued-followups admission.synced). Legacy turns keep
					// waiting for terminal persistence.
					const committedVersion = Number(preflightPayload.expected_messages_v) + 1;
					void admissionCompleted.then(() => {
						if (!personalTurn.legacy) admitPersonalChatTurn(personalTurn, committedVersion);
					});
				}
			} catch (error) {
				await updateMessageStatusForSendRetry(serviceInstance, message, "failed");
				throw error;
			}
		}
		if (message.content !== contentForServer || privacyContentChanged) {
			const canonicalCiphertext = (preflightPayload.encrypted_user_message as
				{ encrypted_content?: string } | undefined)?.encrypted_content;
			await reconcileOptimisticUserCiphertext(
				message.chat_id, message.message_id, message.created_at,
				canonicalCiphertext ?? "", undefined,
				(preflightPayload.encrypted_user_message as { encrypted_pii_mappings?: string | null })?.encrypted_pii_mappings ?? null,
			);
			if (privacyContentChanged) serviceInstance.dispatchEvent(new CustomEvent("chatUpdated", { detail: {
				chat_id: message.chat_id, type: "message_updated", newMessage: canonicalUserMessageForSend(message, contentForServer),
			} }));
		}
		if (pendingBundleConfirmationIdentity) {
			watchMessageEmbedBundleConfirmation(
				pendingBundleConfirmationIdentity,
				Number(preflightPayload.expected_messages_v) + 1,
			);
		}
		try {
			voiceDiagnostics.enter('preflight_serialization');
			const { preflight_id, state: preflightState } = await runSerializedPreflight(async () => {
				if (shouldInvokeTeamAI) assertTeamSendScope();
				const acknowledgement = waitForPreflightAcknowledgement(
					turnId, webSocketService, recordPreflightDebugStep, undefined,
					initialChatHistoryGate.pending(message.chat_id)
				);
				recordPreflightDebugStep("preflight_dispatch_started", {
					turnId,
					webSocketConnected: serviceInstance.webSocketConnected_FOR_SENDERS_ONLY
				});
				voiceDiagnostics.enter('preflight_receipt');
				const privacyTransport = privacyReceipt ? await attachFreshPrivacyReceipt(preflightPayload, privacyReceipt, message) : undefined;
				voiceDiagnostics.enter('preflight_dispatch');
				if (privacyTransport) await webSocketService.sendMessage("chat_turn_preflight", preflightPayload, privacyTransport);
				else await webSocketService.sendMessage("chat_turn_preflight", preflightPayload);
				recordPreflightDebugStep("preflight_dispatch_complete", { turnId });
				voiceDiagnostics.enter('preflight_ack');
				return acknowledgement;
			});
			if (usesPersonalRecovery && preflightState === 'LEGACY') markPersonalChatTurnLegacy(personalTurn);
			forgetVersionConflict(message.message_id);
			initialChatHistoryGate.acknowledge(message.chat_id, message.message_id, turnId, sendWorkspaceIdentity);
			payload.protocol_version = CHAT_RECOVERY_PROTOCOL_VERSION;
			payload.preflight_id = preflight_id;
			durablePreflightId = preflight_id;
		} catch (error) {
			if (
				chat?.team_id && !shouldInvokeTeamAI && error instanceof PreflightRejectionError &&
				DEFINITIVE_TEAM_PREFLIGHT_ERRORS.has(error.code)
			) forgetOrdinaryTeamPreflight(message.chat_id, message.message_id);
			if (isReceiptConnectionMismatch(error) && sendWorkspaceIdentity === getWorkspaceCacheIdentity()) {
				await updateMessageStatusForSendRetry(serviceInstance, message, "waiting_for_internet");
				webSocketService.forceReconnect("chat privacy receipt connection changed");
			} else if (usesPersonalRecovery && isVersionConflict(error)) {
				failPersonalChatTurn(personalTurn, error);
				await endConflictedTurn(message.message_id, {
					isCurrent: () => sendWorkspaceIdentity !== null && sendWorkspaceIdentity === getWorkspaceCacheIdentity(),
					dropFrame: () => clearTurnJournals(message.chat_id, message.message_id),
					setStatus: (status) => updateMessageStatusForSendRetry(serviceInstance, message, status),
					reconnect: () => webSocketService.forceReconnect("chat version changed before the question arrived"),
				});
				// Not thrown on: the pending-message retry would put it back in line for good.
				return;
			} else if (isPreflightAcknowledgementTimeout(error)) {
				await updateMessageStatusForSendRetry(serviceInstance, message, "waiting_for_internet");
				webSocketService.forceReconnect("chat preflight acknowledgement timed out");
			} else {
				await updateMessageStatusForSendRetry(serviceInstance, message, "failed");
			}
			throw error;
		}
	}

	if (projectFocusIntent) {
		if (isIncognitoChat || !durablePreflightId) {
			await updateMessageStatusForSendRetry(serviceInstance, message, "failed");
			throw new Error("Project focus requires a durable chat.");
		}
		try {
			const activation = await activateProjectFocusForSend(projectFocusIntent, {
				chatId: message.chat_id,
				preflightId: durablePreflightId,
				teamId: chat?.team_id ?? null,
			});
			delete payload.active_focus_id;
			try {
				await serviceInstance.applyConfirmedFocusActivation(
					message.chat_id,
					activation.focus_id,
					activation.project_name,
				);
			} catch (error) {
				await deactivateProjectFocus(message.chat_id).catch(() => undefined);
				throw error;
			}
		} catch (error) {
			await updateMessageStatusForSendRetry(serviceInstance, message, "failed");
			throw error;
		}
		// The @Project mention activates the focus only now: the private context
		// collected above saw no focus, so this turn's Project Memories, Focus modes
		// and reference documents are added here.
		await addProjectContextAfterActivation(message.chat_id, contentForServer ?? "", payload);
	}

	// OTel: WebSocket dispatch span — the actual send over the wire
	const wsDispatchSpan = tracer.startSpan('message.send.websocket_dispatch');
	let attemptedTransport = false;
	try {
		if (shouldInvokeTeamAI) assertTeamSendScope();
		attemptedTransport = true;
		voiceDiagnostics.enter('canonical_dispatch');
		await webSocketService.sendMessage("chat_message_added", payload);
		onUserFrameDispatched?.();
	} catch (error) {
		voiceDiagnostics.failed();
		console.error(
			`[ChatSyncService:Senders] Error sending 'chat_message_added' for message_id: ${message.message_id}:`,
			error
		);
		try {
			// Patch only status: re-saving the encrypted row can regenerate its chat key.
			await recordMessageDispatchFailure(serviceInstance, message, attemptedTransport);
		} catch (dbError) {
			console.error(
				`[ChatSyncService:Senders] Error updating message status after dispatch failure for ${message.message_id}:`,
				dbError
			);
		}
	} finally {
		wsDispatchSpan.end();
	}
	} catch (error) {
		voiceDiagnostics.failed();
		throw error;
	} finally {
		implSpan.end();
	}
}

export async function sendCompletedAIResponseImpl(
	serviceInstance: ChatSynchronizationService,
	aiMessage: Message
): Promise<void> {
	// Stop can finalize the local bubble before the worker seals its partial
	// output. Its bound preflight still owns persistence; legacy storage cannot
	// authorize that reply and would leave the following send waiting forever.
	if (aiMessage.role === "assistant" && aiMessage.user_message_id &&
		hasRecoveryBoundPersonalChatMessage(aiMessage.chat_id, aiMessage.user_message_id)) {
		return;
	}
	if (!serviceInstance.webSocketConnected_FOR_SENDERS_ONLY) {
		// Queue for replay on reconnect instead of silently dropping — a dropped
		// ai_response_completed leaves messages_v permanently stale on the server,
		// making the AI reply invisible even after logout+login (no version gap detected).
		const { addPendingAIResponse } = await import("./pendingAIResponses");
		addPendingAIResponse(aiMessage.message_id, aiMessage.chat_id);
		console.warn(
			`[ChatSyncService:Senders] WebSocket not connected. Queued AI response ${aiMessage.message_id} for reconnect.`
		);
		return;
	}

	// CRITICAL: Prevent duplicate sends for the same message ID
	if (serviceInstance.isMessageSyncing(aiMessage.message_id)) {
		console.info(
			`[ChatSyncService:Senders] AI response ${aiMessage.message_id} is already being synced, skipping duplicate send.`
		);
		return;
	}

	// Mark as syncing
	serviceInstance.markMessageSyncing(aiMessage.message_id);

	try {
		// For completed AI responses, we send encrypted content + updated messages_v for Directus storage
		// The server should NOT process this as a new message or trigger AI processing

		// Get the chat to access the chat key for encryption and to increment messages_v
		const chat = await chatDB.getChat(aiMessage.chat_id);
		if (!chat) {
			console.error(
				`[ChatSyncService:Senders] Chat ${aiMessage.chat_id} not found for AI response encryption`
			);
			const { addPendingAIResponse } = await import("./pendingAIResponses");
			addPendingAIResponse(aiMessage.message_id, aiMessage.chat_id);
			serviceInstance.unmarkMessageSyncing(aiMessage.message_id);
			return;
		}

		// MESSAGES_V HANDLING: send the next durable server version, but do not
		// advance local chat metadata until `ai_response_storage_confirmed`. Recovery
		// completions can be visible locally without a terminal Directus row; an
		// optimistic local bump would make the next durable preflight reject with a
		// false version_conflict.
		const newMessagesV = (chat.messages_v || 0) + 1;
		const newLastEdited = aiMessage.created_at;

		console.debug(
			`[ChatSyncService:Senders] Sending AI response messages_v for chat ${chat.chat_id}: ${newMessagesV}`
		);

		const chatKey =
			chatKeyManager.getKeySync(aiMessage.chat_id) ||
			(await chatKeyManager.getKey(aiMessage.chat_id));
		if (
			chatKey &&
			!(await ensureChatKeySafeForWrite(
				aiMessage.chat_id,
				chatKey,
				"assistant response encryption"
			))
		) {
			const { addPendingAIResponse } = await import("./pendingAIResponses");
			addPendingAIResponse(aiMessage.message_id, aiMessage.chat_id);
			serviceInstance.unmarkMessageSyncing(aiMessage.message_id);
			return;
		}

		// Encrypt the completed AI response for storage
		// CRITICAL FIX: await getEncryptedFields since it's now async to prevent storing Promises
		const encryptedFields = await chatDB.getEncryptedFields(
			aiMessage,
			aiMessage.chat_id
		);

		// Create payload with encrypted content AND version info (like user messages)
		const payload = {
			chat_id: aiMessage.chat_id,
			message: {
				message_id: aiMessage.message_id,
				chat_id: aiMessage.chat_id,
				role: aiMessage.role, // 'assistant' or 'system' (for rejection messages like insufficient credits)
				created_at: aiMessage.created_at,
				status: aiMessage.status,
				user_message_id: aiMessage.user_message_id,
				// ONLY encrypted fields - no plaintext content
				encrypted_content: encryptedFields.encrypted_content,
				encrypted_category: encryptedFields.encrypted_category,
				encrypted_model_name: encryptedFields.encrypted_model_name,
				// Thinking content is also encrypted client-side for zero-knowledge sync
				encrypted_thinking_content: encryptedFields.encrypted_thinking_content,
				encrypted_thinking_signature:
					encryptedFields.encrypted_thinking_signature,
				// PII mappings (encrypted) - typically only on user messages, included for completeness
				encrypted_pii_mappings: encryptedFields.encrypted_pii_mappings,
				// Non-encrypted metadata for UI/cost tracking (safe to store as plain integers/booleans)
				has_thinking: aiMessage.has_thinking,
				thinking_token_count: aiMessage.thinking_token_count
			},
			// Version info for chat update (matches user message pattern)
			versions: {
				messages_v: newMessagesV,
				last_edited_overall_timestamp: newLastEdited
			}
		};

		console.debug(
			"[ChatSyncService:Senders] Sending completed AI response for Directus storage:",
			{
				messageId: aiMessage.message_id,
				chatId: aiMessage.chat_id,
				hasEncryptedContent: !!encryptedFields.encrypted_content,
				role: aiMessage.role,
				newMessagesV: newMessagesV,
				hasThinking: !!aiMessage.has_thinking,
				thinkingTokenCount: aiMessage.thinking_token_count || 0
			}
		);

		// Route system messages (e.g., insufficient credits rejections) through the
		// system message handler, since ai_response_completed only accepts role='assistant'.
		if (aiMessage.role === "system") {
			console.debug(
				"[ChatSyncService:Senders] Routing system message through chat_system_message_added:",
				{ messageId: aiMessage.message_id, chatId: aiMessage.chat_id }
			);
			await webSocketService.sendMessage("chat_system_message_added", {
				chat_id: aiMessage.chat_id,
				message: {
					message_id: aiMessage.message_id,
					role: "system",
					encrypted_content: encryptedFields.encrypted_content,
					created_at: aiMessage.created_at,
					// Include user_message_id so other devices can link the rejection to its
					// triggering user message (enables sidebar "Credits needed..." + user preview)
					user_message_id: aiMessage.user_message_id,
					// Preserve status so other devices store the correct state (e.g., "waiting_for_user")
					status: aiMessage.status
				}
			});
		} else {
			// Use a different event type to avoid triggering AI processing
			await webSocketService.sendMessage("ai_response_completed", payload);
		}

		// Dispatch event so UI knows chat was updated
		serviceInstance.dispatchEvent(
			new CustomEvent("chatUpdated", {
				detail: { chat_id: chat.chat_id, chat }
			})
		);
	} catch (error) {
		console.error(
			`[ChatSyncService:Senders] Error sending completed AI response for message_id: ${aiMessage.message_id}:`,
			error
		);
		const { addPendingAIResponse } = await import("./pendingAIResponses");
		addPendingAIResponse(aiMessage.message_id, aiMessage.chat_id);
		// Ensure we unmark on error so it can be retried if needed
		serviceInstance.unmarkMessageSyncing(aiMessage.message_id);
	}
}

/**
 * Send encrypted storage package - Dual-Phase Architecture Phase 2
 * Encrypts user data (user message, title, category) and sends to server for storage
 * AI responses are handled separately via ai_response_completed event
 */
export async function sendEncryptedStoragePackage(
	serviceInstance: ChatSynchronizationService,
	data: {
		chat_id: string;
		plaintext_title?: string;
		plaintext_category?: string;
		plaintext_icon?: string;
		user_message: Message;
		task_id?: string;
		updated_chat?: Chat; // Optional pre-fetched chat with updated versions
		include_encrypted_chat_key?: boolean;
	}
): Promise<void> {
	if (!serviceInstance.webSocketConnected_FOR_SENDERS_ONLY) {
		console.warn(
			"[ChatSyncService:Senders] Cannot send encrypted storage package, WebSocket not connected."
		);
		return;
	}

	// CRITICAL: Prevent duplicate sends for the same user message ID.
	// This guards against ai_typing_started firing twice (e.g. on WebSocket reconnect)
	// which would generate a new chat key the second time (if encrypted_chat_key isn't
	// yet persisted to DB), corrupting the chat for all devices on reload.
	const messageId = data.user_message.message_id;
	if (serviceInstance.isMessageSyncing(messageId)) {
		console.info(
			`[ChatSyncService:Senders] User message ${messageId} is already being synced (encrypted storage package in-flight), skipping duplicate send.`
		);
		return;
	}
	serviceInstance.markMessageSyncing(messageId);

	// CRITICAL FIX: Acquire critical operation lock to prevent clearAll() from wiping
	// the key cache mid-flight. Without this lock, an auth disruption (e.g. token expiry
	// triggering WebSocket "Authentication failed") calls clearAll() which wipes keys.
	// This function then falls through to CASE 2 (new key generation), creating key K2
	// while the user message in IDB was encrypted with K1 — permanent decryption failure.
	chatKeyManager.acquireCriticalOp();

	try {
		const {
			chat_id,
			plaintext_title,
			plaintext_category,
			plaintext_icon,
			user_message,
			task_id,
			updated_chat,
			include_encrypted_chat_key = false
		} = data;

		// Get chat object for version info - use provided chat or fetch from DB
		const chat = updated_chat || (await chatDB.getChat(chat_id));
		if (!chat) {
			console.error(
				`[ChatSyncService:Senders] Chat ${chat_id} not found for encrypted storage`
			);
			return;
		}

		console.debug(
			`[ChatSyncService:Senders] Using chat with title_v: ${chat.title_v}, messages_v: ${chat.messages_v}`
		);

		// CRITICAL FIX: Get chat key properly to ensure consistency across devices
		// 1. First try to get encrypted_chat_key from database
		// 2. If it exists, DECRYPT it to get the original key (ensures same key as other devices)
		// 3. If it doesn't exist (new chat), generate a new key
		//
		// This fixes the sync/encryption issue where a new key was generated if the key
		// wasn't in cache, causing messages to be encrypted with a different key than
		// what's stored in encrypted_chat_key and synced to other devices.
		console.log(
			`[ChatSyncService:Senders] Getting chat key for ${chat_id} (with encryption consistency fix)`
		);

		let encryptedChatKey = await chatDB.getEncryptedChatKey(chat_id);
		let encryptedChatKeyCreatedDuringSend = false;
		// Prefer any cached chat key first (covers hidden chats already unlocked).
		let chatKey: Uint8Array | null = await chatKeyManager.getKey(chat_id);

		if (chatKey && encryptedChatKey) {
			const keyMatches = await encryptedChatKeyMatchesRawKey(
				encryptedChatKey,
				chatKey,
				decryptChatKeyWithMasterKey
			);
			if (keyMatches === false) {
				await abortUnsafeKeyMismatch(
					chat_id,
					encryptedChatKey,
					"cached raw key differs from persisted encrypted_chat_key"
				);
				return;
			}
		}

		if (!chatKey && encryptedChatKey) {
			// CASE 1: encrypted_chat_key exists - MUST decrypt it to get the original key
			// This ensures we use the SAME key that was stored when the chat was created
			console.log(
				`[ChatSyncService:Senders] encrypted_chat_key found for ${chat_id}, decrypting to ensure key consistency...`
			);
			const decryptedKey = await decryptChatKeyWithMasterKey(encryptedChatKey);

			if (decryptedKey) {
				const accepted = chatDB.setChatKey(chat_id, decryptedKey);
				if (!accepted) {
					await abortUnsafeKeyMismatch(
						chat_id,
						encryptedChatKey,
						"decrypted persisted key was rejected by ChatKeyManager"
					);
					return;
				}
				chatKey = decryptedKey;
				console.log(
					`[ChatSyncService:Senders] ✅ Decrypted and cached chat key for ${chat_id}, length: ${chatKey.length}`
				);
			} else {
				// Decryption failed - this is a critical error for regular chats
				// or a hidden chat that is currently locked.
				console.error(
					`[ChatSyncService:Senders] ❌ CRITICAL: Failed to decrypt encrypted_chat_key for ${chat_id}. ` +
						`This indicates master key mismatch, locked hidden chat, or data corruption.`
				);

				// Attempt hidden chat decryption path (if unlocked).
				try {
					const { hiddenChatService } = await import("./hiddenChatService");
					const hiddenResult =
						await hiddenChatService.tryDecryptChatKey(encryptedChatKey);
					if (hiddenResult.chatKey) {
						const accepted = chatDB.setChatKey(chat_id, hiddenResult.chatKey);
						if (!accepted) {
							await abortUnsafeKeyMismatch(
								chat_id,
								encryptedChatKey,
								"hidden-chat decrypted key was rejected by ChatKeyManager"
							);
							return;
						}
						chatKey = hiddenResult.chatKey;
						console.info(
							`[ChatSyncService:Senders] ✅ Decrypted chat key via hidden chat path for ${chat_id}`
						);
					}
				} catch (hiddenError) {
					console.error(
						`[ChatSyncService:Senders] Hidden chat decryption path failed for ${chat_id}:`,
						hiddenError
					);
				}

				if (!chatKey) {
					// IMPORTANT: Do NOT generate a new key for an existing chat.
					// That would corrupt the chat for all devices.
					const error = new Error("Chat encryption key mismatch prevented message storage");
					try {
						const { notificationStore } = await import("../stores/notificationStore");
						notificationStore.error(
							"We could not safely store this message due to an encryption key mismatch. " +
								"Please unlock hidden chats or log in again on this device."
						);
					} catch {
						// If notification import fails, still abort safely.
					}
					promptChatErrorReportConsent({
						chatId: chat_id,
						source: "send-message-chat-key-mismatch",
						error
					});
					return;
				}
			}
		}

		if (!encryptedChatKey) {
			// CASE 2: No encrypted_chat_key - this is a new chat, generate and save key
			// SAFETY: Re-read IDB before generating a new key. Another tab or a deferred
			// write from this tab might have stored encrypted_chat_key since our first read.
			const freshChat = await chatDB.getChat(chat_id);
			const freshEncKey = freshChat?.encrypted_chat_key;
			if (freshEncKey) {
				console.info(
					`[ChatSyncService:Senders] encrypted_chat_key appeared on re-read for ${chat_id} — using existing key instead of generating`
				);
				encryptedChatKey = freshEncKey;
				if (!chatKey) {
					chatKey = await decryptChatKeyWithMasterKey(freshEncKey);
					if (chatKey) {
						const accepted = chatDB.setChatKey(chat_id, chatKey);
						if (!accepted) {
							await abortUnsafeKeyMismatch(
								chat_id,
								freshEncKey,
								"freshly re-read encrypted_chat_key was rejected by ChatKeyManager"
							);
							return;
						}
					}
				}
			}
		}

		if (!encryptedChatKey) {
			console.warn(
				`[ChatSyncService:Senders] ⚠️ encrypted_chat_key missing for ${chat_id}, generating new key (new chat)`
			);
			// New chat on originating device — use locked atomic key creation so another
			// tab cannot generate a different key for the same chat while we are sending.
			// The key is persisted to IDB before any data is encrypted with it.
			// This prevents the race where key K1 is in memory but not in IDB, a
			// disruption wipes memory, and a new key K2 is generated.
			if (!chatKey) {
				chatKey = chatKeyManager.getKeySync(chat_id);
			}

			if (!chatKey) {
				try {
					const result = await chatKeyManager.createAndPersistKeyLocked(chat_id);
					chatKey = result.chatKey;
					encryptedChatKey = result.encryptedChatKey;
					encryptedChatKeyCreatedDuringSend = true;
					chat.encrypted_chat_key = encryptedChatKey;
					console.log(
						`[ChatSyncService:Senders] ✅ Atomically created and persisted key for ${chat_id}: ${encryptedChatKey.substring(0, 20)}...`
					);
				} catch (error) {
					console.error(
						`[ChatSyncService:Senders] ❌ Failed to create/persist chat key for ${chat_id}:`,
						error
					);
				}
			} else {
				// Key found in memory but not persisted — encrypt and save
				encryptedChatKey = await encryptChatKeyWithMasterKey(chatKey);
				if (encryptedChatKey) {
					encryptedChatKeyCreatedDuringSend = true;
					chat.encrypted_chat_key = encryptedChatKey;
					await chatDB.updateChat(chat);
					console.log(
						`[ChatSyncService:Senders] ✅ Persisted existing key for ${chat_id}: ${encryptedChatKey.substring(0, 20)}...`
					);
				} else {
					console.error(
						`[ChatSyncService:Senders] ❌ Failed to encrypt chat key for ${chat_id} - master key may be missing`
					);
				}
			}
		}

		if (!chatKey) {
			console.error(
				`[ChatSyncService:Senders] ❌ CRITICAL: No chat key available for ${chat_id}. Aborting encrypted storage.`
			);
			return;
		}

		console.log(
			`[ChatSyncService:Senders] Chat key obtained for ${chat_id}, length: ${chatKey.length}`
		);

		// Import encryption functions
		// CRITICAL FIX: Ensure user message has content before encrypting
		// If content is missing, try to get it from encrypted_content (shouldn't happen, but defensive)
		if (!user_message.content && user_message.encrypted_content) {
			console.warn(
				`[ChatSyncService:Senders] User message ${user_message.message_id} missing content field, attempting to decrypt from encrypted_content`
			);
			try {
				const decrypted = await decryptWithChatKey(
					user_message.encrypted_content,
					chatKey
				);
				if (decrypted) {
					user_message.content = decrypted;
					console.info(
						`[ChatSyncService:Senders] Successfully decrypted content for message ${user_message.message_id}`
					);
				}
			} catch (decryptError) {
				console.error(
					`[ChatSyncService:Senders] Failed to decrypt content for message ${user_message.message_id}:`,
					decryptError
				);
			}
		}

		// CRITICAL FIX: encryptWithChatKey is async - must await it!
		// Encrypt user message content
		const encryptedUserContent = user_message.content
			? typeof user_message.content === "string"
				? await encryptWithChatKey(user_message.content, chatKey)
				: await encryptWithChatKey(JSON.stringify(user_message.content), chatKey)
			: null;

		// CRITICAL: Validate that we have encrypted content before sending
		if (!encryptedUserContent) {
			console.error(
				`[ChatSyncService:Senders] ❌ CRITICAL: Cannot send encrypted user message ${user_message.message_id} - no content available to encrypt!`,
				{
					hasContent: !!user_message.content,
					hasEncryptedContent: !!user_message.encrypted_content,
					messageId: user_message.message_id,
					chatId: chat_id
				}
			);
			// Don't send if we can't encrypt the user message - this is a critical error
			return;
		}

		// CRITICAL FIX: encryptWithChatKey is async - must await all encryption operations!
		// Encrypt user message metadata
		const encryptedUserSenderName = user_message.sender_name
			? await encryptWithChatKey(user_message.sender_name, chatKey)
			: null;
		const encryptedUserCategory = plaintext_category
			? await encryptWithChatKey(plaintext_category, chatKey)
			: null;

		// NOTE: encrypted_model_name is NOT sent with user messages - it should only be stored on assistant messages
		// The model_name indicates which AI model generated the assistant's response, not which model will respond
		// The model_name will be sent when the assistant message is completed

		// AI response is handled separately - not part of immediate storage

		// Encrypt title with chat-specific key (for chat-level metadata)
		const encryptedTitle = plaintext_title
			? await encryptWithChatKey(plaintext_title, chatKey)
			: null;

		// Encrypt icon with chat-specific key (for chat-level metadata)
		const encryptedIcon = plaintext_icon
			? await encryptWithChatKey(plaintext_icon, chatKey)
			: null;

		// Encrypt category with chat-specific key (for chat-level metadata)
		const encryptedCategory = plaintext_category
			? await encryptWithChatKey(plaintext_category, chatKey)
			: null;

		// Encrypt PII mappings if the user message has any (for cross-device sync).
		// PII mappings map placeholders like [EMAIL_1] back to original values.
		let encryptedPIIMappings: string | null = null;
		if (user_message.pii_mappings && user_message.pii_mappings.length > 0) {
			try {
				const piiMappingsJson = JSON.stringify(user_message.pii_mappings);
				encryptedPIIMappings = await encryptWithChatKey(piiMappingsJson, chatKey);
				console.debug(
					`[ChatSyncService:Senders] Encrypted PII mappings for message ${user_message.message_id}: ${user_message.pii_mappings.length} mappings`
				);
			} catch (piiEncryptError) {
				console.error(
					`[ChatSyncService:Senders] Failed to encrypt PII mappings for message ${user_message.message_id}:`,
					piiEncryptError
				);
			}
		}

		// Create encrypted metadata payload for new handler
		// CRITICAL: Only include metadata fields if they're actually set (not null)
		// For follow-up messages, metadata fields should be undefined/null and NOT included
		interface MetadataPayload {
			chat_id: string;
			team_id?: string;
			message_id: string;
			encrypted_content: string;
			encrypted_sender_name?: string;
			encrypted_category?: string;
			encrypted_pii_mappings?: string;
			encrypted_title?: string;
			encrypted_chat_category?: string;
			encrypted_icon?: string;
			encrypted_chat_summary?: string;
			encrypted_chat_tags?: string;
			encrypted_follow_up_suggestions?: string;
			encrypted_new_chat_suggestions?: string;
			encrypted_top_recommended_apps_for_chat?: string;
			created_at: number;
			encrypted_chat_key?: string;
			versions: {
				messages_v: number;
				title_v: number;
				last_edited_overall_timestamp: number;
			};
			task_id?: string;
			creator_chat_id?: string;
			orchestration_job_id?: string;
		}
		const metadataPayload: MetadataPayload = {
			chat_id,
			...(chat.team_id ? { team_id: chat.team_id } : {}),
			// User message fields (ALWAYS included)
			message_id: user_message.message_id,
			encrypted_content: encryptedUserContent,
			encrypted_sender_name: encryptedUserSenderName,
			encrypted_category: encryptedUserCategory, // User message category
			// NOTE: encrypted_model_name is NOT included for user messages - only for assistant messages
			created_at: user_message.created_at,
			// Version info - use actual values from chat object
			versions: {
				messages_v: chat.messages_v || 0,
				title_v: chat.title_v || 0, // Use title_v from updated chat (should be incremented)
				last_edited_overall_timestamp: user_message.created_at
			},
			task_id,
			// Creator link of a spawned chat: the server stores it after verifying the start_chat job.
			// It must not go into the first-message preflight metadata, whose fields are a fixed set.
			...orchestrationMetadata(chat, user_message)
		};
		if (
			encryptedChatKey &&
			(include_encrypted_chat_key || encryptedChatKeyCreatedDuringSend)
		) {
			metadataPayload.encrypted_chat_key = encryptedChatKey;
		}

		// ONLY include chat metadata fields if they're set (NEW CHATS ONLY)
		// For follow-ups, these will be null and should NOT be sent to avoid overwriting existing metadata
		if (encryptedTitle) {
			metadataPayload.encrypted_title = encryptedTitle;
		}
		if (encryptedIcon) {
			metadataPayload.encrypted_icon = encryptedIcon;
		}
		if (encryptedCategory) {
			metadataPayload.encrypted_chat_category = encryptedCategory;
		}
		// Include encrypted PII mappings on the user message (for cross-device PII restoration)
		if (encryptedPIIMappings) {
			metadataPayload.encrypted_pii_mappings = encryptedPIIMappings;
		}

		console.info("[ChatSyncService:Senders] Sending encrypted chat metadata:", {
			chatId: chat_id,
			messageId: metadataPayload.message_id,
			hasEncryptedTitle: !!encryptedTitle,
			hasEncryptedIcon: !!encryptedIcon,
			hasEncryptedCategory: !!encryptedCategory,
			hasEncryptedUserMessage: !!encryptedUserContent,
			hasEncryptedUserContent: !!metadataPayload.encrypted_content,
			encryptedContentLength: encryptedUserContent?.length || 0,
			titleVersion: metadataPayload.versions.title_v,
			messagesVersion: metadataPayload.versions.messages_v,
			payloadKeys: Object.keys(metadataPayload).join(", ")
		});

		// CRITICAL: Ensure encrypted_content is always included if we have it
		if (!metadataPayload.encrypted_content && encryptedUserContent) {
			console.error(
				`[ChatSyncService:Senders] ❌ CRITICAL BUG: encryptedUserContent exists but not in payload!`,
				{
					encryptedUserContent: encryptedUserContent.substring(0, 50) + "...",
					payloadHasEncryptedContent: !!metadataPayload.encrypted_content
				}
			);
			// Force it into the payload
			metadataPayload.encrypted_content = encryptedUserContent;
		}

		// Send to server via new encrypted_chat_metadata handler
		await webSocketService.sendMessage("encrypted_chat_metadata", metadataPayload);

		// Unmark after successful send so subsequent retries (e.g. from reconnect) are allowed
		// once the in-flight send is confirmed. The guard above prevents concurrent duplicates.
		serviceInstance.unmarkMessageSyncing(messageId);
	} catch (error) {
		console.error(
			"[ChatSyncService:Senders] Error sending encrypted storage package:",
			error
		);
		// Unmark on error so a legitimate retry can proceed
		serviceInstance.unmarkMessageSyncing(messageId);
	} finally {
		// CRITICAL: Always release the lock so deferred clearAll() can proceed.
		chatKeyManager.releaseCriticalOp();
	}
}
