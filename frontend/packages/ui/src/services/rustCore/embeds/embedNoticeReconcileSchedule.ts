/**
 * When a chat open starts its background embed-notice reconcile (feature.embed-user-edits).
 *
 * The reconcile borrows the shared core client and holds it across a server round trip, and
 * page requests wait while the client is lent. Started at the click, it made every open's
 * history read wait 200-500 ms (TASK-3650). The user's action goes first: the reconcile starts
 * once the opened chat's messages are on screen, when the browser is idle (bounded by
 * IDLE_TIMEOUT_MS). A chat that shows no messages (empty or draft-only) has no embed to
 * reconcile and starts nothing: a timed reconcile there only competed with the user's first
 * draft save for the client. The returned function cancels a reconcile not yet started.
 */
export const RECONCILE_IDLE_TIMEOUT_MS = 2_000;
const SHOWN_FALLBACK_DELAY_MS = 50;

export interface ReconcileScheduleEnv {
	requestIdle?: (run: () => void, options: { timeout: number }) => number;
	cancelIdle?: (handle: number) => void;
	setTimer: (run: () => void, ms: number) => unknown;
	clearTimer: (handle: unknown) => void;
}

function browserEnv(): ReconcileScheduleEnv {
	const idle = typeof globalThis.requestIdleCallback === 'function';
	return {
		requestIdle: idle ? (run, options) => globalThis.requestIdleCallback(() => run(), options) : undefined,
		cancelIdle: idle ? (handle) => globalThis.cancelIdleCallback(handle) : undefined,
		setTimer: (run, ms) => globalThis.setTimeout(run, ms),
		clearTimer: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
	};
}

export function scheduleEmbedNoticeReconcile(run: () => void, historyShown: boolean,
	env: ReconcileScheduleEnv = browserEnv()): () => void {
	if (!historyShown) return () => {};
	if (env.requestIdle && env.cancelIdle) {
		const handle = env.requestIdle(run, { timeout: RECONCILE_IDLE_TIMEOUT_MS });
		const cancelIdle = env.cancelIdle;
		return () => cancelIdle(handle);
	}
	// Without idle callbacks (Safari) a shown history waits one short tick so the open's own
	// rendering and reads are queued first.
	const timer = env.setTimer(run, SHOWN_FALLBACK_DELAY_MS);
	return () => env.clearTimer(timer);
}
