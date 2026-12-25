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
import { readableScalar, valueEntries, valueLabel } from '@openmates/ui/src/components/workflows/workflowValuePresentation';
import { S } from './strings';
import { STEP_COLOR } from './palette';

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

/** "8:15" from "08:15"; other strings stay as they are. */
const clock = (t: string): string => t.replace(/^0(\d:)/, '$1');

/** Schedule of a schedule-trigger node in plain words, empty when unknown. */
export function scheduleOfNode(node: WorkflowNode | undefined): string {
	if (!node || node.type !== 'schedule_trigger') return '';
	const sch = rec(node.config?.schedule);
	const type = str(sch.type);
	const time = clock(str(sch.time));
	if (type === 'hourly') return S.everyHour;
	if (type === 'daily') return time ? `${S.everyDay}${time}` : S.everyDay.replace(/, $/, '');
	if (type === 'weekly') {
		const day = str(sch.weekday) || str(sch.day);
		return [S.everyWeek, [day ? label(day) : '', time].filter(Boolean).join(' ')]
			.filter(Boolean)
			.join(', ');
	}
	if (type === 'monthly') return S.everyMonth;
	if (type === 'once' && str(sch.at)) {
		const d = new Date(str(sch.at));
		if (!Number.isNaN(d.getTime()))
			return S.oncePrefix + new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(d);
	}
	return '';
}

/** The pill text of a workflow: its schedule in words, else the server's summary. */
export function whyOf(wf: WorkflowSummary, graph?: WorkflowGraph): string {
	const trigger = graph?.nodes.find((n) => n.id === graph.trigger_node_id);
	const fromGraph = scheduleOfNode(trigger);
	if (fromGraph) return fromGraph;
	const s = wf.trigger_summary;
	if (!s || s === 'draft') return S.draft;
	// The list has no graph; the server's summary reads "daily at 07:00".
	const [, type, time] = /^(\w+)(?: at (\S+))?$/.exec(s) ?? [];
	if (type === 'daily') return time ? `${S.everyDay}${clock(time)}` : S.everyDay.replace(/, $/, '');
	if (type === 'weekly') return [S.everyWeek, time && clock(time)].filter(Boolean).join(', ');
	if (type === 'monthly') return S.everyMonth;
	if (type === 'hourly') return S.everyHour;
	return label(s);
}

/** The question a check step asks, from its real condition: "Rain expected?", "Delay more than 10?". */
function checkQuestion(cfg: Record<string, unknown>): string {
	if (cfg.mode === 'ai') return str(cfg.question);
	const { left, op, right } = rec(cfg.predicate);
	const field = str(left).split('.').at(-1)?.replace(/_/g, ' ') ?? '';
	if (!field) return '';
	const name = field[0].toUpperCase() + field.slice(1);
	if (op === 'exists') return `${name} ${S.exists}?`;
	if (typeof right === 'boolean' && ['eq', 'ne', 'neq'].includes(str(op)))
		return (op === 'eq') === right ? `${name}?` : `${name} ${S.isNo}?`;
	const words = S.compare[str(op)];
	const value = readableScalar(right);
	return words && value ? `${name} ${words} ${value}?` : '';
}

/** Face of one step: coloured square glyph, kind label, main value, secondary line. */
export function stepFace(node: WorkflowNode): StepFace {
	const title = node.title?.trim() ?? '';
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
		const input = rec(cfg.input);
		const q = str(input.prompt) || str(input.question) || str(input.message);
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
			main: title || label(str(cfg.skill_id))
		};
	}
	if (isCheck(node)) {
		// "Check" as a title only repeats the kind above it.
		const own = title.toLowerCase() === S.check.toLowerCase() ? '' : title;
		return { kind: 'check', glyph: 'br', color: STEP_COLOR.check, small: S.check, main: own || checkQuestion(cfg) || S.check };
	}
	if (isMessage(node)) {
		return {
			kind: 'message',
			glyph: 'ch',
			color: STEP_COLOR.message,
			small: S.sendMessage,
			main: title || S.sendMessage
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
			label: o.label,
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
	if (['failed', 'cancelled', 'timed_out', 'error'].includes(run.status)) return 'failed';
	return 'running';
}

/** The day of a run. One that has only just started has no time yet, so its state stands there instead. */
export function runLabel(run: WorkflowRun, now = new Date()): string {
	const at = run.started_at || run.finished_at;
	if (at) return dayLabel(at, now);
	return { done: S.finished, running: S.running, failed: S.failed }[runState(run)];
}

/** The node's config as plain "Label: value" lines (internal ids are hidden by the shared helper). */
export function fieldLines(node: WorkflowNode, depth = 0, value: unknown = node.config): string[] {
	const lines: string[] = [];
	for (const [key, v] of valueEntries(value)) {
		const pad = '  '.repeat(depth);
		if (Array.isArray(v)) {
			const scalars = v.filter((x) => typeof x !== 'object');
			if (scalars.length === v.length) lines.push(`${pad}${valueLabel(key)}: ${v.map((x) => readableScalar(x, key) || String(x)).join(', ')}`);
			else lines.push(`${pad}${valueLabel(key)}: ${v.length}`);
		} else if (v && typeof v === 'object') {
			lines.push(`${pad}${valueLabel(key)}:`, ...fieldLines(node, depth + 1, v));
		} else if (v !== null && v !== undefined && v !== '') {
			lines.push(`${pad}${valueLabel(key)}: ${readableScalar(v, key) || String(v)}`);
		}
	}
	return lines;
}
