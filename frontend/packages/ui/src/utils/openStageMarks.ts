/**
 * Fixed-name performance marks for the chat-open breakdown (click -> chat row ->
 * header -> history window -> published -> first readable frame). Marks carry
 * a stage name only, never ids or content, so they are safe in every build.
 * The open-speed spec (real-inference-chat-open-speed.spec.ts) reads them with
 * `performance.getEntriesByType('mark')` relative to the click.
 */
export function markOpenStage(stage: string): void {
	if (typeof performance !== 'undefined' && typeof performance.mark === 'function') {
		performance.mark(`openmates:open:${stage}`);
	}
}
