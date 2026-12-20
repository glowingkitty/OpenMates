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

/**
 * True for the empty placeholder document a settled answer shows while its plan resolves.
 * Compared by shape, not identity: the page keeps messages in Svelte state, which wraps
 * each content object in a proxy, so the placeholder constant is never the same object.
 */
export function isPlaceholderDocument(content: unknown): boolean {
	if (!content || typeof content !== 'object') return false;
	const doc = content as { type?: unknown; content?: unknown };
	if (doc.type !== 'doc' || !Array.isArray(doc.content) || doc.content.length !== 1) return false;
	const block = doc.content[0] as { type?: unknown; content?: unknown } | null;
	return block?.type === 'paragraph' && (block.content === undefined || (Array.isArray(block.content) && block.content.length === 0));
}

/**
 * True while a settled answer among the newest messages still shows the placeholder
 * document and `planPending` confirms its plan is still being resolved.
 */
export function answersAwaitingPlans<M extends PlanHoldMessage>(
	messages: readonly M[],
	planPending: (message: M) => boolean,
): boolean {
	return messages
		.slice(-OPEN_PLAN_HOLD_TAIL)
		.some((m) => m.role === 'assistant' && m.status !== 'streaming' && isPlaceholderDocument(m.content) && planPending(m));
}
