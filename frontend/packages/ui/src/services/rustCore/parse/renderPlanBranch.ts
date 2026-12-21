/**
 * Flag branch for the assistant render plan used by the synchronous message
 * mapper in ChatHistory.svelte.
 *
 * Flag off (default): exactly the previous synchronous createAssistantRenderPlan
 * call, so output and bundle stay unchanged (the Rust branch below is statically
 * dead and its dynamic import is eliminated by the build).
 *
 * Flag on (VITE_OPENMATES_RUST_CORE=1): the shared Rust `parse` unit decides the
 * blocks asynchronously. The mapper stays synchronous and reads the resolved
 * plan from a per-message cache; a miss starts the (serialized per message)
 * async computation and returns null, and `onRenderPlanReady` tells the page to
 * remap that message once the plan is available. There is no TypeScript
 * fallback for block decisions: a refused call is logged and the message keeps
 * its last resolved document.
 *
 * Final plans are also kept in a bounded memo across chat views (MAX_FINAL_PLANS,
 * newest kept), keyed by message id and checked against the exact markdown, phase
 * and chat. Reopening a chat then shows its settled answers in the first frame
 * instead of an empty message until the Worker answers (TASK-3650). The memo
 * holds decrypted text, so it is cleared with the other workspace caches (logout,
 * key or team change).
 *
 * spec: specifications/surfaces/sdk#sdk.client.thin-platform-boundary
 */
import {
	createAssistantRenderPlan,
	type AssistantRenderPlan,
	type CreateAssistantRenderPlanOptions,
} from '../../../message_parsing/streamingMessageBlocks';
import { registerWorkspaceCacheClear } from '../../workspaceCacheLifecycle';
import { markOpenStage } from '../../../utils/openStageMarks';

const RUST_PARSE_BUILD: boolean = import.meta.env.VITE_OPENMATES_RUST_CORE === '1';

type PlanOptions = Omit<CreateAssistantRenderPlanOptions, 'previous'>;
interface MessageState {
	/** Key of the newest request: markdown + phase + chat id. */
	requested: string;
	/** Key of the plan stored in the page plan map. */
	resolved: string | null;
	chain: Promise<void>;
	/** Consecutive failed requests; picks the delay before the next attempt. */
	failures: number;
}

/** Delay before a failed plan request is tried again (last value repeats). */
const RETRY_DELAYS_MS = [1_000, 3_000, 10_000, 30_000];

const states = new Map<string, MessageState>();
/** Final plans by message id, oldest first (Map insertion order). */
const finalPlans = new Map<string, { key: string; plan: AssistantRenderPlan }>();
export const MAX_FINAL_PLANS = 400;
registerWorkspaceCacheClear(() => finalPlans.clear());

function rememberFinalPlan(messageId: string, key: string, options: PlanOptions, plan: AssistantRenderPlan): void {
	if (options.phase !== 'final') return;
	finalPlans.delete(messageId);
	finalPlans.set(messageId, { key, plan });
	while (finalPlans.size > MAX_FINAL_PLANS) finalPlans.delete(finalPlans.keys().next().value as string);
}
const readyListeners = new Set<(messageId: string) => void>();
let generation = 0;

function keyOf(markdown: string, options: PlanOptions): string {
	return `${options.phase}\u0000${options.chatId ?? ''}\u0000${markdown}`;
}

/** Subscribe to "plan for this message resolved"; returns the unsubscribe. */
export function onRenderPlanReady(listener: (messageId: string) => void): () => void {
	readyListeners.add(listener);
	return () => { readyListeners.delete(listener); };
}

/** True when render plans resolve asynchronously (flag-on build). */
export function renderPlansAreAsync(): boolean {
	return RUST_PARSE_BUILD;
}

/** Forget in-flight and cached state (account switch / chat teardown). */
export function resetRenderPlanState(): void {
	generation++;
	states.clear();
}

function schedule(
	messageId: string,
	markdown: string,
	options: PlanOptions,
	plans: Map<string, AssistantRenderPlan>,
	state: MessageState,
	key: string,
): void {
	const startedIn = generation;
	state.chain = state.chain.then(async () => {
		// A reset dropped this request: the page asks again in the current generation.
		if (startedIn !== generation) return askToRemap(messageId);
		// A newer request superseded this one; only the newest needs a plan.
		if (state.requested !== key) return;
		try {
			markOpenStage('plan-request');
			const { createAssistantRenderPlanRust } = await import('./rustAssistantRenderPlan');
			const plan = await createAssistantRenderPlanRust(markdown, { ...options, previous: plans.get(messageId) });
			if (startedIn !== generation) return askToRemap(messageId);
			// A remembered final plan already answered a newer request: keep it. (A newer
			// request still in flight does not discard this one: streaming shows each step.)
			if (state.requested !== key && state.resolved === state.requested) return;
			plans.set(messageId, plan);
			state.resolved = key;
			state.failures = 0;
			rememberFinalPlan(messageId, key, options, plan);
			markOpenStage('plan-ready');
			for (const listener of readyListeners) listener(messageId);
		} catch (error) {
			console.error('[rust-parse] assistant render plan failed', error);
			retryAfterFailure(messageId, state, key, startedIn);
		}
	});
}

/**
 * A reset (another chat view torn down, a chat reloaded) dropped this request
 * while it was in flight. The page that still shows the message must request
 * it again: only a ready notification remaps a message, so without this it
 * keeps its empty placeholder. The remap starts a fresh request in the current
 * generation (the reset cleared this message's state).
 */
function askToRemap(messageId: string): void {
	for (const listener of readyListeners) listener(messageId);
}

/**
 * A failed request (the parse unit did not answer) must not leave the message
 * without a plan for the rest of the page's life: forget the request after a
 * growing delay and ask the page to remap, which requests the plan again.
 */
function retryAfterFailure(messageId: string, state: MessageState, key: string, startedIn: number): void {
	const delay = RETRY_DELAYS_MS[Math.min(state.failures, RETRY_DELAYS_MS.length - 1)];
	state.failures++;
	setTimeout(() => {
		if (startedIn !== generation || state.requested !== key || state.resolved === key) return;
		state.requested = '';
		for (const listener of readyListeners) listener(messageId);
	}, delay);
}

/** True while a plan for this message was requested and has not resolved or failed yet. */
export function renderPlanPending(messageId: string): boolean {
	const state = states.get(messageId);
	return !!state && state.requested !== '' && state.resolved !== state.requested && state.failures === 0;
}

/**
 * True after a plan request for this message failed and no plan has resolved
 * since. The page then shows the plain text instead of an empty message.
 */
export function renderPlanRequestFailed(messageId: string): boolean {
	return (states.get(messageId)?.failures ?? 0) > 0;
}

/**
 * Returns the plan for this exact source, or null when it is still resolving
 * (flag on only). `plans` holds the newest resolved plan per message (the
 * `previous` for the next diff and the stale document shown while resolving).
 */
export function resolveAssistantRenderPlan(
	messageId: string,
	markdown: string,
	options: PlanOptions,
	plans: Map<string, AssistantRenderPlan>,
): AssistantRenderPlan | null {
	if (!RUST_PARSE_BUILD) {
		const plan = createAssistantRenderPlan(markdown, { ...options, previous: plans.get(messageId) });
		plans.set(messageId, plan);
		return plan;
	}
	// The page already has an empty placeholder for a stream without text.
	// Leave the Worker free for the first chunk that can produce a document.
	if (options.phase === 'streaming' && !markdown.trim()) return null;

	const key = keyOf(markdown, options);
	let state = states.get(messageId);
	if (!state) {
		state = { requested: '', resolved: null, chain: Promise.resolve(), failures: 0 };
		states.set(messageId, state);
	}
	if (state.resolved === key) return plans.get(messageId) ?? null;
	const remembered = finalPlans.get(messageId);
	if (remembered?.key === key) {
		plans.set(messageId, remembered.plan);
		state.requested = key;
		state.resolved = key;
		return remembered.plan;
	}
	if (state.requested !== key) {
		state.requested = key;
		schedule(messageId, markdown, options, plans, state, key);
	}
	return null;
}
