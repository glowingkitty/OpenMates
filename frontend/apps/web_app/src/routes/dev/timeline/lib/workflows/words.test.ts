// contract-test-file: tooling
/** A run shows its day, and never 1 January 1970 while it has no time yet. */
import { expect, it, vi } from 'vitest';
import type { WorkflowRun } from '@repo/ui';
import { runLabel, runNote, runState } from './words';

// The app's real helpers: the unit tests do not know the package's own name.
vi.mock('@openmates/ui/src/components/workflows/workflowBuilder', () => import('../../../../../../../../packages/ui/src/components/workflows/workflowBuilder'));
vi.mock('@openmates/ui/src/components/workflows/workflowValuePresentation', () =>
	import('../../../../../../../../packages/ui/src/components/workflows/workflowValuePresentation')
);

const NOW = new Date(2026, 11, 24, 12);
const at = (day: number): number => new Date(2026, 11, day, 9).getTime() / 1000;
const run = (more: Partial<WorkflowRun>): WorkflowRun => ({ id: 'r', workflow_id: 'w', version_id: 'v', status: 'running', trigger_type: 'manual', ...more });

it.each([
	[{ started_at: at(24) }, 'Today'],
	[{ started_at: at(23), finished_at: at(24) }, 'Yesterday'],
	[{ started_at: null, finished_at: at(23), status: 'failed' }, 'Yesterday'],
	[{ started_at: at(21) }, 'Mon 21 December']
])('names the day of a run with a time: %o', (more, words) => {
	expect(runLabel(run(more), NOW).replace(',', '')).toBe(words);
});

it.each([
	[{}, 'Running'],
	[{ started_at: null, finished_at: null, status: 'queued' }, 'Running'],
	[{ started_at: 0 }, 'Running'],
	[{ status: 'completed' }, 'Finished'],
	[{ status: 'cancelled' }, 'Failed']
])('names the state of a run without a time: %o', (more, words) => {
	expect(runLabel(run(more), NOW)).toBe(words);
});

it.each([
	['completed', 'done', ''],
	['running', 'running', 'Running'],
	['waiting', 'running', 'Running'],
	['cancellation_requested', 'running', 'Running'],
	['failed', 'failed', 'Did not finish'],
	['cancelled', 'failed', 'Did not finish'],
	['skipped_by_user', 'failed', 'Did not finish']
])('only a finished run counts as done: %s', (status, state, note) => {
	const one = run({ status, started_at: at(24), error_summary: 'Step failed (WORKFLOW_NODE_TIMEOUT)' });
	expect([runState(one), runNote(one)]).toEqual([state, note]);
});
