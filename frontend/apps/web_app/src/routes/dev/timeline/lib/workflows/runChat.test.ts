// contract-test-file: tooling
/** A run leads to the chat its message arrived in, and to nothing before that. */
import { expect, it } from 'vitest';
import type { WorkflowRun } from '@repo/ui';
import { chatOfRun } from './runChat';

const run = (...results: Record<string, unknown>[]): WorkflowRun =>
	({
		id: 'r', workflow_id: 'w', version_id: 'v', status: 'completed', trigger_type: 'manual',
		node_runs: results.map((output_summary, i) => ({ node_id: `n${i}`, node_type: 'send_chat_message', status: 'completed', output_summary }))
	}) as unknown as WorkflowRun;

it('is the chat of the step whose message has arrived', () => {
	expect(chatOfRun(run({ rain_expected: true }, { status: 'acknowledged', chat_id: 'c1' }))).toBe('c1');
});

it.each([
	['no steps', run()],
	['nothing written', run({ rain_expected: true })],
	['still on its way', run({ status: 'delivery_pending', chat_id: 'c1' })],
	['not delivered', run({ status: 'failed', chat_id: 'c1' })],
	['no chat named', run({ status: 'acknowledged' })]
])('is none: %s', (_what, one) => {
	expect(chatOfRun(one)).toBeUndefined();
});
