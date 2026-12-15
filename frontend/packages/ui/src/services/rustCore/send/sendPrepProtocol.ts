/**
 * `sendPrep` unit protocol of the shared Rust core Worker (unitPort.ts wire v1).
 *
 * Message preparation, preflight and offline-outbox decisions run in shared Rust
 * (packages/openmates-rust/src/web_send_prep/*.rs). The page keeps IndexedDB, the
 * WebSocket and per-connection batch bookkeeping; it sends minimal change fields
 * and applies the answer. The unit holds no account state and does no IO.
 */
import type { UnitProtocol } from '../host/unitPort';

/** The only fields of a queued offline change that decide replay order. */
export interface OutboxOrderRow {
	chat_id: string;
	team_id?: string | null;
	type: string;
	queue_order?: number | null;
}
export interface OfflineReceiptCounts { processed: number; errors: number; conflicts: number }

/** Routing fields of the user profile; the unit validates and copies them for one turn. */
export interface RoutingProfileFields {
	disabled_ai_models?: unknown;
	disabled_ai_servers?: unknown;
	server_region_preference?: unknown;
}
export interface RoutingRestrictionsAnswer {
	ok: boolean;
	restrictions?: { disabled_ai_models: string[]; disabled_ai_servers: Record<string, string[]>; server_region_preference: 'eu' | 'global' };
}

/** Page-read facts that decide whether a queued deferred draft deletion may replay. */
export interface DeferredDeleteFacts {
	editorOnChat: boolean; editorUnsaved: boolean; localExists: boolean;
	hasDraft: boolean; hasPreview: boolean; draftVersion: number | null;
}

/** One server frame and the retained user turn it may end (see turn_outcome.rs). */
export interface TurnOutcomeRequest {
	kind: string; payload: Record<string, unknown>;
	chatId: string; messageId: string; turnId: string;
}
/** `finished`: the server already answered this turn; `rejected`: it refused it for good. */
export type TurnOutcome = 'finished' | 'rejected' | 'none';

/** Facts about one prewarmed receipt, read by the page at Send time (send_privacy_prewarm.rs). */
export interface PrewarmReceiptFacts {
	ageMs: number; hasReceiptId: boolean; alreadyConsumed: boolean; authCurrent: boolean;
	scopeCurrent: boolean; mutationCurrent: boolean; noPendingMutations: boolean; connectionCurrent: boolean;
}
export type PrewarmReceiptDecision = 'reuse' | 'refresh' | 'miss';
export type PrivacyPrewarmRequest =
	| ({ op: 'receipt' } & PrewarmReceiptFacts)
	| { op: 'scanKey'; text: string }
	| { op: 'scan'; prewarmedText: string; finalText: string; prewarmedPolicy: string; finalPolicy: string };

/** Reply-settled marker op (reply_settled.rs); only `check` can answer `skip: true`. */
export type ReplySettledRequest =
	| { op: 'mark'; chatId: string; workspace: string; messagesV: number; assistantMessageId: string }
	| { op: 'check'; chatId: string; workspace: string; messagesV: number }
	| { op: 'recoverySignal'; chatId: string }
	| { op: 'connectionLost' }
	| { op: 'reset' };

/** A Project turn's context inside `chat_turn_admit` (inline_context.rs). */
export type InlineContextRequest =
	| { op: 'attach'; payload: Record<string, unknown>; details: Record<string, unknown>; routing?: Record<string, unknown> }
	| { op: 'ack'; ack: Record<string, unknown>; settled: string[] };
/** `attach` answers `payload` (null: keep separate frames); `ack` answers `action` and `phase`. */
export interface InlineContextResponse {
	payload?: Record<string, unknown> | null;
	action?: 'stored' | 'resend' | 'rejected';
	phase?: 'routing' | 'details';
}

export interface SendPrepUnitProtocol extends UnitProtocol {
	inlineContext: { request: InlineContextRequest; response: InlineContextResponse };
	replySettled: { request: ReplySettledRequest; response: { skip: boolean } };
	deferredDeleteReplay: { request: DeferredDeleteFacts; response: { eligible: boolean } };
	/** `ready`: indices into `rows` in replay order; `retained`: rows with ambiguous order. */
	orderOffline: { request: { rows: OutboxOrderRow[] }; response: { ready: number[]; retained: number } };
	routingRestrictions: { request: RoutingProfileFields; response: RoutingRestrictionsAnswer };
	turnOutcome: { request: TurnOutcomeRequest; response: { outcome: TurnOutcome } };
	privacyPrewarm: { request: PrivacyPrewarmRequest; response: { decision?: PrewarmReceiptDecision; hash?: string; reuse?: boolean } };
	offlineReceipt: {
		request: {
			changeIds: string[]; terminalConflictDeleteIds: string[]; successfulIds: string[];
			counts: OfflineReceiptCounts | null;
		};
		response: { accepted: string[]; retiredConflictIds: string[] };
	};
}

/** Worker module exports (snake_case, JSON text) of browser_send_prep.rs. */
export interface SendPrepBinding {
	send_prep_order_offline(input: string): string;
	send_prep_offline_receipt(input: string): string;
	send_prep_routing_restrictions(input: string): string;
	send_prep_deferred_delete(input: string): string;
	send_prep_turn_outcome(input: string): string;
	send_prep_reply_settled(input: string): string;
	send_prep_privacy_prewarm(input: string): string;
	send_prep_inline_context(input: string): string;
}

const BINDING_EXPORTS: readonly (keyof SendPrepBinding)[] = ['send_prep_order_offline', 'send_prep_offline_receipt', 'send_prep_routing_restrictions', 'send_prep_deferred_delete', 'send_prep_turn_outcome', 'send_prep_reply_settled', 'send_prep_privacy_prewarm', 'send_prep_inline_context'];

export function isSendPrepBinding(value: unknown): value is SendPrepBinding {
	if (typeof value !== 'object' || value === null) return false;
	const binding = value as Record<string, unknown>;
	return BINDING_EXPORTS.every((name) => typeof binding[name] === 'function');
}
