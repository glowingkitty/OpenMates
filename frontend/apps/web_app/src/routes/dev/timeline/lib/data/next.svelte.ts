/**
 * What comes next on the timeline (contract: data/next.svelte.ts), from existing services only:
 * the workflow store, the task board and the account's pending reminders. A source that fails is
 * named in `nextUp.error`; the others still show. Appointments are left out: the web app has no
 * service that reads calendar events by itself. Reminders are personal (the server's list
 * carries no team), so a team workspace shows only its workflows and tasks.
 */
import { get } from 'svelte/store';
import {
	getApiEndpoint,
	isWorkflowRunTaskProjectionViewModel,
	listTaskBoardItems,
	peekTaskBoardItems,
	subscribeUserTasks,
	workflowApiRequest,
	workflowWorkspaceStore,
	type TasksBoardItem,
	type UserTaskViewModel,
	type WorkflowDetail,
	type WorkflowGraph,
	type WorkflowSummary
} from '@repo/ui';
import { activeTeamId } from '@openmates/ui/src/stores/teamStore';
import type { TimelineCard } from '../core/types';
import { calmly } from '../projects/calmReads';
import { nextAfter, stepFace } from '../workflows/words';
import { nextCards, type PendingReminder } from './nextCards';
import { S } from './nextStrings';
import { projectIndex, projectList, projectOfChat } from './projectList.svelte';
import { droppedBySignOut, readSettled } from './readSettled';

/** The sources are read again this often while the page is visible. */
const REFRESH_MS = 5 * 60_000;
/** After a planned time the server needs a moment to set the next one. */
const AFTER_START_MS = 20_000;

type Source = keyof typeof S.failed;

class NextUp {
	ready = $state(false);
	workflows = $state.raw<WorkflowSummary[]>([]);
	tasks = $state.raw<UserTaskViewModel[]>([]);
	reminders = $state.raw<PendingReminder[]>([]);
	/** Step names per workflow version, read once each. */
	steps = $state.raw<Record<string, string[]>>({});
	failed = $state.raw<Partial<Record<Source, string>>>({});
	now = $state(Date.now());

	cards: TimelineCard[] = $derived.by(() => {
		// The chat-to-project index is a plain map; its version says when to look again.
		void projectIndex.version;
		return nextCards(
			{
				workflows: this.workflows,
				tasks: this.tasks,
				reminders: this.reminders,
				projectById: (id) => projectList.items.find((p) => p.id === id),
				projectOfChat,
				stepsOf: (id) => this.steps[id] ?? []
			},
			this.now
		);
	});

	error: string | null = $derived(
		(Object.keys(this.failed) as Source[])
			.map((source) => S.failed[source]())
			.join(' ') || null
	);
}
export const nextUp = new NextUp();

const userTasks = (items: TasksBoardItem[]): UserTaskViewModel[] =>
	items.filter((t): t is UserTaskViewModel => !isWorkflowRunTaskProjectionViewModel(t));

async function fetchReminders(): Promise<PendingReminder[]> {
	const res = await fetch(getApiEndpoint('/v1/settings/reminders'), { credentials: 'include' });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const data = (await res.json()) as { success: boolean; reminders?: PendingReminder[] };
	if (!data.success) throw new Error(S.refused);
	return data.reminders ?? [];
}

/** At most this many workflows are asked for their steps; the later ones show their description. */
const STEPS_FOR = 12;
/** Workflow version whose steps are known or were asked for. */
const askedSteps = new Map<string, string>();

/** What the workflow does after it starts, in order; at a check, the way of its first answer. */
function stepNames(graph: WorkflowGraph): string[] {
	const names: string[] = [];
	const seen = new Set<string>();
	let node = graph.nodes.find((n) => n.id === graph.trigger_node_id);
	while (node && !seen.has(node.id)) {
		seen.add(node.id);
		if (node.id !== graph.trigger_node_id) names.push(stepFace(node).main);
		const from: string = node.id;
		const next = nextAfter(graph, node) ?? graph.edges.find((e) => e.from === from)?.to;
		node = graph.nodes.find((n) => n.id === next);
	}
	return names;
}

/** Reads the steps of the soonest workflows; without them the card shows the description. */
async function loadSteps(): Promise<void> {
	const soonest = nextUp.workflows
		.filter((w) => w.enabled && (w.next_run_at ?? 0) * 1000 > nextUp.now && askedSteps.get(w.id) !== w.current_version_id)
		.sort((a, b) => (a.next_run_at ?? 0) - (b.next_run_at ?? 0))
		.slice(0, STEPS_FOR);
	await Promise.all(
		soonest.map(async ({ id, current_version_id }) => {
			askedSteps.set(id, current_version_id);
			try {
				const { workflow } = await calmly(() =>
					workflowApiRequest<{ workflow: WorkflowDetail }>(`/v1/workflows/${encodeURIComponent(id)}`)
				);
				if (askedSteps.get(id) === current_version_id) nextUp.steps = { ...nextUp.steps, [id]: stepNames(workflow.graph) };
			} catch (error) {
				console.error('[timeline next] The steps of a workflow could not be loaded', error);
			}
		})
	);
}

/** Counts loads, so an answer for an earlier workspace is dropped. */
let round = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let stop: (() => void) | null = null;

async function load(): Promise<void> {
	const mine = ++round;
	clearTimeout(timer);
	const read = async <T>(source: Source, from: () => Promise<T>, take: (value: T) => void) => {
		try {
			const value = await readSettled(from);
			if (mine !== round) return;
			take(value);
			const { [source]: _done, ...rest } = nextUp.failed;
			nextUp.failed = rest;
		} catch (error) {
			if (mine !== round || droppedBySignOut(error)) return;
			console.error(`[timeline next] ${source} could not be loaded`, error);
			nextUp.failed = { ...nextUp.failed, [source]: error instanceof Error ? error.message : String(error) };
		}
	};
	await Promise.all([
		read('workflows', () => workflowWorkspaceStore.loadWorkflows({ force: true }), (list) => (nextUp.workflows = list)),
		read('tasks', () => listTaskBoardItems({}, { force: true }), (items) => (nextUp.tasks = userTasks(items))),
		read(
			'reminders',
			async () => (get(activeTeamId) ? [] : fetchReminders()),
			(list) => (nextUp.reminders = list)
		)
	]);
	if (mine !== round || !stop) return;
	nextUp.now = Date.now();
	nextUp.ready = true;
	void loadSteps();
	const soonest = nextUp.cards.find((c) => c.time > nextUp.now)?.time ?? Infinity;
	timer = setTimeout(refresh, Math.min(REFRESH_MS, soonest - nextUp.now + AFTER_START_MS));
}

/** A hidden page waits; it reads again as soon as it is looked at. */
function refresh(): void {
	if (document.visibilityState === 'visible') void load();
}

/** Starts reading and keeps the list current; returns the stop function. */
export function startNext(): () => void {
	if (stop) return stop;
	let generation: number | null = null;
	let team: string | null | undefined;
	const reset = (): void => {
		nextUp.ready = false;
		nextUp.tasks = [];
		nextUp.reminders = [];
		nextUp.steps = {};
		askedSteps.clear();
		nextUp.failed = {};
	};
	const stops: (() => void)[] = [];
	stop = () => {
		round++;
		clearTimeout(timer);
		stops.forEach((s) => s());
		stop = null;
	};
	stops.push(
		workflowWorkspaceStore.subscribe((s) => {
			nextUp.workflows = s.workflows;
			// The app emptied its caches (other account or team): read everything again.
			if (generation !== null && generation !== s.generation) {
				reset();
				void load();
			}
			generation = s.generation;
		}),
		subscribeUserTasks(() => {
			const items = peekTaskBoardItems();
			if (items) nextUp.tasks = userTasks(items);
		}),
		activeTeamId.subscribe((id) => {
			const now = id ?? null;
			if (now === team) return;
			team = now;
			reset();
			void load();
		})
	);
	document.addEventListener('visibilitychange', refresh);
	stops.push(() => document.removeEventListener('visibilitychange', refresh));
	return stop;
}
