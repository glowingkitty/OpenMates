/**
 * Plain-words helpers of the workflows area: schedule, step kinds, run dates.
 * Pure functions over the real graph and run objects; nothing is invented.
 */
import type {
	WorkflowGraph,
	WorkflowNode,
	WorkflowRun,
	WorkflowSummary
} from '@repo/ui';
import {
	checkOptions,
	isAskAi,
	isCheck,
	isMessage,
	isTrigger,
	label
} from '@openmates/ui/src/components/workflows/workflowBuilder';
import { readableScalar } from '@openmates/ui/src/components/workflows/workflowValuePresentation';
import { S } from './strings';
import { STEP_COLOR } from './palette';
import { scheduleOfNode, summaryWords } from './schedule';
import { nameOf, spoken } from './plainText';
import { stepText } from './stepText';

export type StepKind = 'trigger' | 'app' | 'ai' | 'check' | 'message' | 'other';

export interface StepFace {
	kind: StepKind;
	glyph: string;
	color: string;
	small: string;
	main: string;
	extra?: string;
}

const rec = (v: unknown): Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The pill text of a workflow: its schedule in words, else the server's summary. */
export function whyOf(wf: WorkflowSummary, graph?: WorkflowGraph): string {
	const trigger = graph?.nodes.find((n) => n.id === graph.trigger_node_id);
	const fromGraph = scheduleOfNode(trigger);
	if (fromGraph) return fromGraph;
	const s = wf.trigger_summary;
	if (!s || s === 'draft') return S.draft;
	return summaryWords(s, wf.next_run_at) ?? label(s);
}

/** The question a check step asks, from its real condition: "Rain expected?", "Delay more than 10?". */
function checkQuestion(cfg: Record<string, unknown>): string {
	if (cfg.mode === 'ai') return spoken(str(cfg.question));
	const { left, op, right } = rec(cfg.predicate);
	const field = nameOf(str(left).replace(/[{}]/g, ''));
	if (!field) return '';
	const name = field[0].toUpperCase() + field.slice(1);
	if (op === 'exists') return `${name} ${S.exists}?`;
	if (typeof right === 'boolean' && ['eq', 'ne', 'neq'].includes(str(op)))
		return (op === 'eq') === right ? `${name}?` : `${name} ${S.isNo}?`;
	const words = S.compare[str(op)];
	const value = spoken(readableScalar(right) ?? '');
	return words && value ? `${name} ${words} ${value}?` : '';
}

/** Face of one step: coloured square glyph, kind label, main value, secondary line. */
export function stepFace(node: WorkflowNode): StepFace {
	const title = spoken(node.title ?? '');
	const cfg = rec(node.config);
	if (isTrigger(node)) {
		const sched = scheduleOfNode(node);
		return {
			kind: 'trigger',
			glyph: 'dt',
			color: STEP_COLOR.trigger,
			small: node.type === 'schedule_trigger' ? S.timeTrigger : S.otherTrigger,
			main: sched || title || label(node.type)
		};
	}
	if (isAskAi(node)) {
		const q = stepText(node);
		return {
			kind: 'ai',
			glyph: 'sp',
			color: STEP_COLOR.ai,
			small: S.askAi,
			main: title || q || S.askAi,
			extra: title && q ? q : undefined
		};
	}
	if (node.type === 'app_skill_action') {
		const app = label(str(cfg.app_id) || 'app');
		return {
			kind: 'app',
			glyph: 'dn2',
			color: STEP_COLOR.app,
			small: `${S.useApp}${app}`,
			main: title || label(str(cfg.skill_id)),
			extra: stepText(node) || undefined
		};
	}
	if (isCheck(node)) {
		// "Check" as a title only repeats the kind above it.
		const own = title.toLowerCase() === S.check.toLowerCase() ? '' : title;
		const question = checkQuestion(cfg);
		return { kind: 'check', glyph: 'br', color: STEP_COLOR.check, small: S.check, main: own || question || S.check, extra: (own && question) || undefined };
	}
	if (isMessage(node)) {
		return {
			kind: 'message',
			glyph: 'ch',
			color: STEP_COLOR.message,
			small: S.sendMessage,
			main: title || spoken(str(cfg.title)) || S.sendMessage,
			extra: stepText(node) || undefined
		};
	}
	return { kind: 'other', glyph: 'dn2', color: STEP_COLOR.other, small: S.otherStep, main: title || label(node.type) };
}

/** Branches of a check node: real option labels, else Yes / No by edge branch name. */
export function branchesOf(
	graph: WorkflowGraph,
	node: WorkflowNode
): { key: string; label: string; to: string | null }[] {
	const out = graph.edges.filter((e) => e.from === node.id);
	const options = checkOptions(node);
	if (options.length) {
		return options.map((o) => ({
			key: o.id,
			label: spoken(o.label),
			to: out.find((e) => e.branch === o.id)?.to ?? null
		}));
	}
	const pick = (names: string[]): string | null =>
		out.find((e) => e.branch && names.includes(e.branch.toLowerCase()))?.to ?? null;
	return [
		{ key: 'yes', label: S.yes, to: pick(['true', 'yes', 'matched']) },
		{ key: 'no', label: S.no, to: pick(['false', 'no', 'unmatched']) }
	];
}

/**
 * Linear walk along edges from the trigger; the first non-branch edge continues. The server sends
 * `branch: null` for an unnamed edge. After a check only an unnamed or "default" edge continues:
 * the server runs that step whichever answer came out.
 */
export function nextAfter(graph: WorkflowGraph, node: WorkflowNode): string | null {
	if (isCheck(node)) return graph.edges.find((e) => e.from === node.id && (!e.branch || e.branch === 'default'))?.to ?? null;
	return graph.edges.find((e) => e.from === node.id && !e.branch)?.to ?? graph.edges.find((e) => e.from === node.id)?.to ?? null;
}

/** "Today", "Yesterday", else "Mon, 21 December". `at` is in seconds. */
export function dayLabel(at: number, now = new Date()): string {
	const d = new Date(at * 1000);
	const midnight = (x: Date): number => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
	const days = Math.round((midnight(now) - midnight(d)) / 86400000);
	if (days === 0) return S.today;
	if (days === 1) return S.yesterday;
	return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'long' }).format(d);
}

export type RunState = 'done' | 'running' | 'failed';
export function runState(run: WorkflowRun): RunState {
	if (['completed', 'succeeded'].includes(run.status)) return 'done';
	if (['failed', 'cancelled', 'skipped_by_user', 'timed_out', 'error'].includes(run.status)) return 'failed';
	return 'running';
}

/** What stands under the day of a run that did not finish, or not yet; the tick says the rest. */
export function runNote(run: WorkflowRun): string {
	if (!run.started_at && !run.finished_at) return '';
	return { done: '', running: S.running, failed: S.notDone }[runState(run)];
}

/** The day of a run. One that has only just started has no time yet, so its state stands there instead. */
export function runLabel(run: WorkflowRun, now = new Date()): string {
	const at = run.started_at || run.finished_at;
	if (at) return dayLabel(at, now);
	return { done: S.finished, running: S.running, failed: S.failed }[runState(run)];
}
