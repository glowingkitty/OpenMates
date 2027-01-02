// figma-visual-proof: not-required. This file parses the turn acknowledgement protocol.
/** Wait for the durable preflight result from the turn that opened this waiter. */
const CHAT_PREFLIGHT_TIMEOUT_MS = 60_000;
const CHAT_PREFLIGHT_TIMEOUT_MESSAGE = "Encrypted chat preflight acknowledgement timed out.";
const PREFLIGHT_ERROR_CODES = new Set([
	"client_update_required", "durable_preflight_failed", "immutable_chat_key_mismatch",
	"preflight_expired", "preflight_mismatch", "preflight_required",
	"recovery_key_mismatch", "message_identity_mismatch", "team_chat_scope_mismatch",
	"version_conflict", "existing_chat_metadata_forbidden", "project_focus_admission_unavailable"
]);
/** Other requests report a missing chat too, so this one only counts with the turn it names. */
const CHAT_GONE = "chat_not_found";

type EventHandler = (payload: unknown) => void;
export interface PreflightEventSource {
	on(event: string, handler: EventHandler): void;
	off(event: string, handler: EventHandler): void;
}
type RecordDebugStep = (step: string, details?: Record<string, unknown>) => void;

export class PreflightRejectionError extends Error {
	constructor(readonly code: string, message: string) { super(message); }
}

/** The chat of this question is not on the server any more: it can only be asked in a new one. */
export function isChatGoneRejection(error: unknown): boolean {
	return error instanceof PreflightRejectionError && error.code === CHAT_GONE;
}

export function isPreflightAcknowledgementTimeout(error: unknown): boolean {
	return error instanceof Error && error.message === CHAT_PREFLIGHT_TIMEOUT_MESSAGE;
}

export interface AdmittedProjectFocus {
	project_id: string;
	focus_id: string;
	activation_id?: string;
	team_id?: string | null;
	inventory_revision?: string;
	active?: true;
}

export function waitForPreflightAcknowledgement(
	turnId: string,
	events: PreflightEventSource,
	recordDebugStep: RecordDebugStep,
	signal?: AbortSignal,
	requireExactTurnId = false,
): Promise<{ preflight_id: string; state?: string; project_focus?: AdmittedProjectFocus }> {
	return new Promise((resolve, reject) => {
		recordDebugStep("preflight_waiter_registered", { turnId });
		const timeout = globalThis.setTimeout(() => {
			recordDebugStep("preflight_ack_timeout", { turnId });
			cleanup();
			reject(new Error(CHAT_PREFLIGHT_TIMEOUT_MESSAGE));
		}, CHAT_PREFLIGHT_TIMEOUT_MS);
		const handleAck = (payload: unknown) => {
			const ack = payload as {
				turn_id?: string; preflight_id?: string; state?: unknown;
				project_focus?: { project_id?: unknown; focus_id?: unknown; activation_id?: unknown; team_id?: unknown; inventory_revision?: unknown; active?: unknown };
			};
			if (requireExactTurnId ? ack.turn_id !== turnId : !!ack.turn_id && ack.turn_id !== turnId) {
				recordDebugStep("preflight_ack_ignored_turn_mismatch", {
					turnId, receivedTurnId: ack.turn_id
				});
				return;
			}
			if (!ack.preflight_id) {
				recordDebugStep("preflight_ack_missing_id", { turnId });
				cleanup();
				reject(new Error("Encrypted chat preflight acknowledgement omitted preflight_id."));
				return;
			}
			recordDebugStep("preflight_ack_received", { turnId });
			cleanup();
			// Epoch-zero servers answer state LEGACY: no sealed recovery job will exist.
			resolve({
				preflight_id: ack.preflight_id,
				...(typeof ack.state === "string" ? { state: ack.state } : {}),
				...(typeof ack.project_focus?.project_id === "string"
					&& typeof ack.project_focus?.focus_id === "string" ? {
						project_focus: {
							project_id: ack.project_focus.project_id,
							focus_id: ack.project_focus.focus_id,
							...(typeof ack.project_focus.activation_id === "string" ? { activation_id: ack.project_focus.activation_id } : {}),
							...(requireExactTurnId && ack.project_focus.active === true
								&& typeof ack.project_focus.inventory_revision === "string"
								&& /^[a-f0-9]{64}$/.test(ack.project_focus.inventory_revision)
								? { active: true as const, inventory_revision: ack.project_focus.inventory_revision } : {}),
							...(typeof ack.project_focus.team_id === "string" ? { team_id: ack.project_focus.team_id }
								: ack.project_focus.team_id === null ? { team_id: null } : {}),
						},
					} : {}),
			});
		};
		const handleError = (payload: unknown) => {
			const error = payload as { code?: string; message?: string; turn_id?: string };
			if (!error.code) return;
			if (error.code === CHAT_GONE ? error.turn_id !== turnId : !PREFLIGHT_ERROR_CODES.has(error.code)) return;
			// Old servers omit turn_id; when present it must match this waiter.
			if (error.turn_id && error.turn_id !== turnId) return;
			recordDebugStep("preflight_error_received", { turnId, code: error.code });
			cleanup();
			reject(new PreflightRejectionError(error.code, error.message || "Encrypted chat preflight was rejected."));
		};
		const handleDebug = (payload: unknown) => {
			const debug = payload as { turn_id?: string; phase?: string };
			if (debug.turn_id !== turnId || !debug.phase) return;
			recordDebugStep(`preflight_server_${debug.phase}`, { turnId });
		};
		const handleAbort = () => {
			cleanup();
			reject(new DOMException("Preflight waiter cancelled", "AbortError"));
		};
		const cleanup = () => {
			globalThis.clearTimeout(timeout);
			signal?.removeEventListener("abort", handleAbort);
			events.off("chat_turn_preflight_ack", handleAck);
			events.off("error", handleError);
			events.off("chat_turn_preflight_debug", handleDebug);
		};
		events.on("chat_turn_preflight_ack", handleAck);
		events.on("error", handleError);
		events.on("chat_turn_preflight_debug", handleDebug);
		if (signal?.aborted) handleAbort();
		else signal?.addEventListener("abort", handleAbort, { once: true });
	});
}

/** Finish the local retry write before replay can mark the message synced. */
export async function recoverTimedOutAdmission(input: {
  isCurrent: () => boolean;
  persistWaiting: () => Promise<void>;
  reconnect: () => void;
}): Promise<void> {
  if (!input.isCurrent()) return;
  try { await input.persistWaiting(); }
  catch { /* Reconnect still owns recovery when local status storage is unavailable. */ }
  if (input.isCurrent()) input.reconnect();
}
