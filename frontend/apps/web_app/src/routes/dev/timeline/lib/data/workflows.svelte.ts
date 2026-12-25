/**
 * Data module of the workflows area: the real workflow store of the app, seen as one `$state`
 * object (summaries, details, runs) plus the actions the screens need (run, switch, test step,
 * steps edited while the page is open). Errors are kept in `wf.error`, shown and console-logged.
 */
import {
	workflowWorkspaceStore,
	workflowApiRequest,
	type WorkflowDetail,
	type WorkflowNode,
	type WorkflowRun,
	type WorkflowRunDetail,
	type WorkflowSummary
} from '@repo/ui';
import { isAskAi } from '@openmates/ui/src/components/workflows/workflowBuilder';
import { streamWorkflowStepTest } from '@openmates/ui/src/services/workflowStepTestStream';
import { mayTest, testableSkills, type SkillCapability } from '../workflows/stepTest';

export const wf = $state<{
	ready: boolean;
	list: WorkflowSummary[];
	details: Record<string, WorkflowDetail>;
	runs: Record<string, WorkflowRun[]>;
	/** Ids of the steps edited since the workflow's page was opened, per workflow. */
	changed: Record<string, string[]>;
	/** Ids of the app skills whose steps may be tested; empty until the server's list is here. */
	testable: string[];
	error: string | null;
	/** Changes when the app empties its workspace caches (sign-in, account or team change). */
	generation: number;
}>({ ready: false, list: [], details: {}, runs: {}, changed: {}, testable: [], error: null, generation: 0 });

let subscribed = false;
function subscribe(): void {
	if (subscribed) return;
	subscribed = true;
	workflowWorkspaceStore.subscribe((s) => {
		wf.list = s.workflows;
		wf.details = s.detailsById;
		wf.runs = s.runsByWorkflowId;
		wf.generation = s.generation;
	});
}

function fail(what: string, e: unknown): string {
	const msg = e instanceof Error ? e.message : String(e);
	console.error(`[timeline workflows] ${what}`, e);
	wf.error = `${what}: ${msg}`;
	return msg;
}

/** Call from an effect that reads `wf.generation`, so an emptied cache is loaded again. */
export async function loadAll(): Promise<void> {
	subscribe();
	try {
		await workflowWorkspaceStore.loadWorkflows();
		wf.error = null;
	} catch (e) {
		fail('Could not load workflows', e);
	} finally {
		wf.ready = true;
	}
}

/** Each open workflow as it was when its page was opened; edits are marked against it. */
const opened = new Map<string, WorkflowDetail>();

/** The node as text with sorted keys, so only a real difference counts as a change. */
function fingerprint(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) =>
		v && typeof v === 'object' && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
			: v
	);
}

/** Ids of the steps in `now` that are new or differ from the same step in `before`. */
function changedSteps(before: WorkflowDetail, now: WorkflowDetail): string[] {
	if (before.current_version_id === now.current_version_id) return [];
	const old = new Map(before.graph.nodes.map((n) => [n.id, fingerprint(n)]));
	return now.graph.nodes.filter((n) => old.get(n.id) !== fingerprint(n)).map((n) => n.id);
}

/** Reads once which app skills may be tested; a failed read is tried again with the next opened workflow. */
async function loadTestable(): Promise<void> {
	if (wf.testable.length) return;
	try {
		const { capabilities } = await workflowApiRequest<{ capabilities: SkillCapability[] }>('/v1/workflows/capabilities');
		wf.testable = testableSkills(capabilities);
	} catch (e) {
		console.error('[timeline workflows] which steps can be tested could not be read', e);
	}
}

/** Opens one workflow with its runs; nothing counts as changed yet. */
export async function loadOne(id: string): Promise<void> {
	subscribe();
	void loadTestable();
	opened.delete(id);
	wf.changed[id] = [];
	try {
		opened.set(id, await workflowWorkspaceStore.selectWorkflow(id, { force: true }));
		wf.error = null;
	} catch (e) {
		fail('Could not load the workflow', e);
	}
}

/** Reads an open workflow again and marks the steps edited since `loadOne` (by voice, chat or CLI). */
export async function refreshOne(id: string): Promise<void> {
	const before = opened.get(id);
	if (!before) return loadOne(id);
	try {
		const now = await workflowWorkspaceStore.selectWorkflow(id, { force: true });
		if (opened.get(id) === before) wf.changed[id] = changedSteps(before, now);
		wf.error = null;
	} catch (e) {
		fail('Could not refresh the workflow', e);
	}
}

export async function setEnabled(id: string, enabled: boolean): Promise<boolean> {
	try {
		await workflowWorkspaceStore.setWorkflowEnabled(id, enabled);
		wf.error = null;
		return true;
	} catch (e) {
		fail('Could not change the switch', e);
		return false;
	}
}

const PENDING = ['accepted', 'queued', 'running', 'cancellation_requested'];

/** Starts a manual run and follows it until it ends (at most ~2 minutes). */
export async function runNow(
	id: string,
	onStatus: (status: string) => void
): Promise<WorkflowRun | null> {
	try {
		let run: WorkflowRun = await workflowWorkspaceStore.runWorkflow(id, { mode: 'manual' });
		onStatus(run.status);
		for (let i = 0; i < 60 && PENDING.includes(run.status); i++) {
			await new Promise((r) => setTimeout(r, Math.min(1500 + i * 500, 5000)));
			run = await workflowWorkspaceStore.getWorkflowRun(id, run.id);
			onStatus(run.status);
		}
		wf.error = null;
		return run;
	} catch (e) {
		fail('Could not run the workflow', e);
		return null;
	}
}

export interface StepTestResult {
	ok: boolean;
	text: string;
}

const summaryText = (o: Record<string, unknown> | undefined): string => {
	if (!o) return '';
	if (typeof o.answer === 'string') return o.answer;
	if (typeof o.summary === 'string') return o.summary;
	return Object.entries(o)
		.filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v))
		.slice(0, 6)
		.map(([k, v]) => `${k.replace(/_/g, ' ')}: ${String(v)}`)
		.join('\n');
};

/** Whether a step offers the test: AI steps use the existing streaming test, others polling. */
export const canTest = (node: WorkflowNode): boolean => mayTest(node, wf.testable);

/** Tests one step through the existing request + polling API. */
export async function testStep(workflowId: string, node: WorkflowNode): Promise<StepTestResult> {
	const path = `/v1/workflows/${encodeURIComponent(workflowId)}/steps/${encodeURIComponent(node.id)}/test`;
	const body = { node, input: {}, upstream_outputs: {} };
	const finish = (run: WorkflowRunDetail): StepTestResult => {
		const result = run.node_runs?.find((r) => r.node_id === node.id);
		if (run.status === 'completed') return { ok: true, text: summaryText(result?.output_summary ?? run.output_summary) };
		const err = result?.error_summary ?? run.error_summary ?? run.status;
		console.error('[timeline workflows] step test failed', err);
		return { ok: false, text: err };
	};
	try {
		if (isAskAi(node)) {
			const controller = new AbortController();
			const run = await streamWorkflowStepTest(path, body, () => undefined, controller.signal);
			return finish(run);
		}
		const data = await workflowApiRequest<{ run: WorkflowRunDetail }>(path, {
			method: 'POST',
			body: JSON.stringify(body)
		});
		let run = data.run;
		for (let i = 0; i < 60 && PENDING.includes(run.status); i++) {
			await new Promise((r) => setTimeout(r, Math.min(1500 + i * 500, 5000)));
			run = await workflowWorkspaceStore.getWorkflowRun(workflowId, run.id);
		}
		return finish(run);
	} catch (e) {
		const msg = fail('Could not test the step', e);
		return { ok: false, text: msg };
	}
}
