/**
 * Page binding of the Rust "reply settled" marker (reply_settled.rs).
 *
 * The core decides whether a warm follow-up send may skip the reply-recovery
 * discovery round trip; this file only forwards facts (a live reply persisted,
 * a recovery job seen, the connection ended) and asks the one question. A failed
 * unit call never skips: discovery then runs exactly as before.
 */
import { websocketStatus } from '../../../stores/websocketStatusStore';
import { sendPrepCall } from './sendPrepUnitClient';

const RUST_CORE_BUILD: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === '1';

function tell(change: Parameters<typeof sendPrepCall<'replySettled'>>[1]): void {
	if (!RUST_CORE_BUILD) return;
	// A lost marker update only means the next send runs discovery; log the op, never the payload.
	void sendPrepCall('replySettled', change).catch(() => console.warn(`[ReplySettled] marker update failed op=${change.op}`));
}

/** A completed assistant reply delivered live was persisted locally at `messagesV`. */
export function markReplySettled(chatId: string, workspace: string, messagesV: number, assistantMessageId: string): void {
	tell({ op: 'mark', chatId, workspace, messagesV, assistantMessageId });
}

/** A recovery job was announced for the chat. */
export function signalReplyRecovery(chatId: string): void {
	tell({ op: 'recoverySignal', chatId });
}

/** True when the core proves no reply of this chat can be missing locally. */
export async function maySkipReplyRecovery(chatId: string, workspace: string, messagesV: number): Promise<boolean> {
	if (!RUST_CORE_BUILD) return false;
	try {
		return (await sendPrepCall('replySettled', { op: 'check', chatId, workspace, messagesV })).skip === true;
	} catch {
		return false;
	}
}

/** Drops every proof of a ended connection or workspace (logout, switch). */
export function resetReplySettled(): void {
	tell({ op: 'reset' });
}

if (RUST_CORE_BUILD) websocketStatus.subscribe((state) => {
	if (state.status !== 'connected') tell({ op: 'connectionLost' });
});
