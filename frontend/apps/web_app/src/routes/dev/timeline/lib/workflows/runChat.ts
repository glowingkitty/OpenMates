/**
 * The chat a finished workflow run wrote to, from the result the server keeps with the run's
 * message step. As in the current app it counts once the message has arrived in the chat; a run
 * that wrote nothing, or whose message is still on its way, has none.
 */
import type { WorkflowRun } from '@repo/ui';

export function chatOfRun(run: WorkflowRun): string | undefined {
	for (const { output_summary: sent } of run.node_runs ?? [])
		if (sent?.status === 'acknowledged' && typeof sent.chat_id === 'string' && sent.chat_id) return sent.chat_id;
	return undefined;
}
