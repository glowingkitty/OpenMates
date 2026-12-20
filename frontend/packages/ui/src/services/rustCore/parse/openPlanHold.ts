/**
 * Decides whether an opened chat waits a moment for its answers' render plans (TASK-3650).
 *
 * On the flag-on build a settled assistant answer shows an empty document until the Rust
 * parse unit in the shared Worker returns its render plan. On a device that has not shown
 * the chat before, no plan is remembered, so the user's message painted first and the
 * answer (with its embed placeholders) followed 70-190 ms later. The chat view instead stays
 * hidden while answers in the rendered tail still wait for their plan, at most
 * OPEN_PLAN_HOLD_MAX_MS, so the whole chat appears in one frame. Reopened chats reuse the
 * remembered final plans and are never held.
 */

/** Longest an opened chat stays hidden waiting for plans; after it, the chat shows as is. */
export const OPEN_PLAN_HOLD_MAX_MS = 400;
/** Only the newest messages decide: they are the ones on screen when a chat opens. */
export const OPEN_PLAN_HOLD_TAIL = 6;

export interface PlanHoldMessage {
	role: string;
	status?: string;
	content: unknown;
}

/** True while a settled answer among the newest messages still shows the empty placeholder document. */
export function answersAwaitingPlans(messages: readonly PlanHoldMessage[], emptyDoc: unknown): boolean {
	return messages
		.slice(-OPEN_PLAN_HOLD_TAIL)
		.some((m) => m.role === 'assistant' && m.status !== 'streaming' && m.content === emptyDoc);
}
