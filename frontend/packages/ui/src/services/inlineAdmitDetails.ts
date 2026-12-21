// figma-visual-proof: not-required. This service packs Project context into the admission frame; nothing visible changes.
/**
 * A focused Project turn's details context inside `chat_turn_admit`
 * (server capability `chat_turn_admit_inline_context_v1`; proposal
 * docs/proposals/project-edit-latency.md step 1; spec
 * `chats.send.immediate-admission`). Flag-on builds only.
 *
 * The page still builds the details values (Projects are shell-owned on the
 * web) from the Project snapshot prepared at click time. The shared Rust core
 * (`sendPrep` `inlineContext`, inline_context.rs) packs them into the admit
 * frame and decides each `chat_turn_context_ack`. The server stores the
 * details only when admission confirms the activation they were built for;
 * any phase it answers `not_applied` is sent afterwards as an ordinary
 * `chat_turn_context_ready` frame, built fresh for the confirmed focus.
 */
import type { UnfocusedInlineContext } from './projectSendContextDetails';
import { sendPrepCall } from './rustCore/send/sendPrepUnitClient';

type Phase = 'routing' | 'details';
type Handler = (payload: unknown) => void;
export interface InlineAckEvents {
	on(event: string, handler: Handler): void;
	off(event: string, handler: Handler): void;
}
export interface InlineAdmitIdentity { chat_id: string; turn_id: string; message_id: string; request_id: string }

/** Both acks arrive right after admission in the same server handler. */
const ACK_TIMEOUT_MS = 20_000;

/**
 * The admit frame with the details inline, or null to keep the separate
 * frames. Before the frame leaves, the exact phases are retained (routing as
 * `{}`, which the server derives for a confirmed focus) so a replay after a
 * reconnect repeats them byte for byte instead of conflicting.
 */
export async function attachInlineAdmitDetails(input: {
	frame: Record<string, unknown>;
	activationId: string | null | undefined;
	details: () => Promise<Record<string, unknown> | null>;
	retain: (phase: Phase, frame: Record<string, unknown>) => Promise<boolean>;
	identity: InlineAdmitIdentity;
	recordPhase: (phase: string) => void;
}): Promise<Record<string, unknown> | null> {
	if (!input.activationId) return null;
	input.recordPhase('inline_details_begin');
	const details = await input.details();
	if (!details) return null;
	input.recordPhase('inline_details_collected');
	const packed = await sendPrepCall('inlineContext', { op: 'attach', payload: input.frame, details });
	input.recordPhase('inline_details_packed');
	if (!packed.payload) {
		input.recordPhase('inline_details_too_large');
		return null;
	}
	const retained = await input.retain('routing', { ...input.identity, phase: 'routing', context: {} })
		&& await input.retain('details', { ...input.identity, phase: 'details', context: details });
	if (!retained) return null;
	input.recordPhase('inline_details_ready');
	return { ...packed.payload, inline_context_activation_id: input.activationId };
}

/**
 * Pack both ordinary-turn phases with the same core serializer as a focused
 * turn. The server applies them only if admission confirms no Project focus.
 */
export async function attachUnfocusedInlineContext(input: {
	frame: Record<string, unknown>;
	prepared: UnfocusedInlineContext;
	identity: InlineAdmitIdentity;
	retain: (phase: Phase, frame: Record<string, unknown>) => Promise<string | null>;
	discard: (phase: Phase, sealed: string) => Promise<void>;
}): Promise<Record<string, unknown> | null> {
	const { frame, prepared, identity, retain, discard } = input;
	const packed = await sendPrepCall('inlineContext', {
		op: 'attach', payload: frame, routing: prepared.routing, details: prepared.details,
	});
	if (!packed.payload || !prepared.isCurrent()) return null;

	// Remove only this attempt's unsent copies if the directory changed while
	// retaining. Existing copies belong to exact-ID replay.
	const written: Array<{ phase: Phase; sealed: string }> = [];
	let ready = false;
	try {
		for (const phase of ['routing', 'details'] as const) {
			const sealed = await retain(phase, { ...identity, phase, context: prepared[phase] });
			if (!sealed) return null;
			written.push({ phase, sealed });
			if (!prepared.isCurrent()) return null;
		}
		ready = true;
		return { ...packed.payload, inline_context_unfocused: true };
	} finally {
		if (!ready) await Promise.all(written.map(({ phase, sealed }) => discard(phase, sealed)));
	}
}

/**
 * Collect this turn's two inline acks and let the core decide each one.
 * Resolves with the phases the client must still send, or `rejected` /
 * `abandoned` when nothing more may be sent (a rejected phase ends the turn
 * through its own terminal; a missing ack is left to the reconnect replay).
 * Register before the admit frame is sent: the acks can precede the
 * admission acknowledgement's handling.
 */
export function watchInlineContextAcks(identity: InlineAdmitIdentity, events: InlineAckEvents): {
	result: Promise<{ stored: Set<Phase>; resend: Set<Phase> } | 'rejected' | 'abandoned'>;
	cancel: () => void;
} {
	const stored = new Set<Phase>();
	const resend = new Set<Phase>();
	let finish!: (value: { stored: Set<Phase>; resend: Set<Phase> } | 'rejected' | 'abandoned') => void;
	const result = new Promise<{ stored: Set<Phase>; resend: Set<Phase> } | 'rejected' | 'abandoned'>((resolve) => { finish = resolve; });
	let done = false;
	const stop = (value: { stored: Set<Phase>; resend: Set<Phase> } | 'rejected' | 'abandoned') => {
		if (done) return;
		done = true;
		clearTimeout(timer);
		events.off('chat_turn_context_ack', listener);
		finish(value);
	};
	let queue = Promise.resolve();
	const listener: Handler = (payload) => {
		const ack = payload as Record<string, unknown> | null;
		if (!ack || ack.chat_id !== identity.chat_id || ack.message_id !== identity.message_id
			|| ack.turn_id !== identity.turn_id || ack.request_id !== identity.request_id) return;
		// Decide acks in arrival order; the core refuses a repeated phase.
		queue = queue.then(async () => {
			if (done) return;
			const step = await sendPrepCall('inlineContext', { op: 'ack', ack, settled: [...stored, ...resend] });
			if (step.action === 'rejected') return stop('rejected');
			if (step.phase) (step.action === 'stored' ? stored : resend).add(step.phase);
			if (stored.size + resend.size === 2) stop({ stored, resend });
		}).catch(() => stop('rejected'));
	};
	const timer = setTimeout(() => stop('abandoned'), ACK_TIMEOUT_MS);
	events.on('chat_turn_context_ack', listener);
	return { result, cancel: () => stop('abandoned') };
}
