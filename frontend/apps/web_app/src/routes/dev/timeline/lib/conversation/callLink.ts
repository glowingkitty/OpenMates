/**
 * Bridge to the call (`../call/`). The conversation works without it: the folder is looked
 * up at build time, and while it is missing no call is ever running and nothing is offered.
 */
interface CallState {
	readonly status: string;
	/** Words of the call that are not in the conversation yet. */
	readonly line: string;
	readonly speaker: string | null;
}

const api = import.meta.glob<{ call: CallState }>('../call/api.svelte.ts', { eager: true });
const core = import.meta.glob<{ closeCallCore: () => void }>('../call/core.ts', { eager: true });

const NO_CALL: CallState = { status: 'idle', line: '', speaker: null };

export const call: CallState = Object.values(api)[0]?.call ?? NO_CALL;

/** Ends what a call opened for itself; nothing to do without the call. */
export function closeCall(): void {
	Object.values(core)[0]?.closeCallCore();
}
