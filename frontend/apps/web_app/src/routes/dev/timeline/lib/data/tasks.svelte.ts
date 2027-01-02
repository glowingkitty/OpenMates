/**
 * Tasks data of the timeline interface: the real task board and the project list from the
 * existing services, as one reactive object. Units: `dueAt` and `updatedAt` are seconds.
 * Failures are kept in `error` (shown by the views) and reported to the console.
 */
import { timelineCard } from '../projects/chatCards';
import { wf } from './workflows.svelte';
import { droppedBySignOut, readSettled } from './readSettled';
import {
	listTaskBoardItems,
	peekTaskBoardItems,
	subscribeUserTasks,
	listProjects,
	peekProjects,
	subscribeProjects,
	isWorkflowRunTaskProjectionViewModel,
	type TasksBoardItem,
	type ProjectViewModel,
	type WorkflowSummary
} from '@repo/ui';

export type TaskColumn = 'todo' | 'doing' | 'done';

export const tasksData: {
	ready: boolean;
	items: TasksBoardItem[];
	projects: ProjectViewModel[];
	error: string | null;
} = $state({ ready: false, items: [], projects: [], error: null });

export function columnOf(item: TasksBoardItem): TaskColumn {
	if (item.status === 'done') return 'done';
	if (item.status === 'in_progress') return 'doing';
	return 'todo';
}

export const isReadOnly = (item: TasksBoardItem): boolean => isWorkflowRunTaskProjectionViewModel(item);

export function projectOf(item: TasksBoardItem): ProjectViewModel | undefined {
	const id = item.linkedProjectIds[0];
	return id ? tasksData.projects.find((p) => p.project_id === id) : undefined;
}

/** The workflow behind a planned or finished run on the board. Needs the loaded workflow list. */
export function workflowOf(item: TasksBoardItem): WorkflowSummary | undefined {
	return isWorkflowRunTaskProjectionViewModel(item) ? wf.list.find((w) => w.id === item.workflowId) : undefined;
}

/** A run carries the server's raw "name - 2026-12-25 06:00 UTC"; show the workflow's own name. */
export function titleOf(item: TasksBoardItem): string {
	if (!isWorkflowRunTaskProjectionViewModel(item)) return item.title;
	return workflowOf(item)?.title ?? item.title.replace(/ - \d{4}-\d\d-\d\d \d\d:\d\d UTC$/, '');
}

export function taskById(id: string | null): TasksBoardItem | undefined {
	return id ? tasksData.items.find((t) => t.task_id === id) : undefined;
}

function fail(what: string, err: unknown): void {
	if (droppedBySignOut(err)) return;
	console.error(`[timeline/tasks] ${what}`, err);
	tasksData.error = `${what.replace(/ could not be loaded$/, '')} can't be loaded right now.`;
}

function takePeek(): void {
	const items = peekTaskBoardItems();
	if (items) {
		tasksData.items = items;
		tasksData.ready = true;
	}
	const projects = peekProjects();
	if (projects) tasksData.projects = projects;
}

/** Reloads the board from the service (used at start and after a failed save). */
export async function reloadTasks(): Promise<void> {
	try {
		tasksData.items = await readSettled(() => listTaskBoardItems({}, { force: true }));
		tasksData.ready = true;
		tasksData.error = null;
	} catch (err) {
		fail('Tasks could not be loaded', err);
	}
}

/** Starts listening; returns the stop function. Call from a view's `$effect`. */
export function startTasks(): () => void {
	takePeek();
	const stopTasks = subscribeUserTasks(takePeek);
	const stopProjects = subscribeProjects(takePeek);
	void reloadTasks();
	readSettled(() => listProjects())
		.then((p) => (tasksData.projects = p))
		.catch((err: unknown) => fail('Projects could not be loaded', err));
	return () => {
		stopTasks();
		stopProjects();
	};
}

/** Picture of the task's chat: the timeline card's picture of `primaryChatId`, else none. */
export function taskPicture(item: TasksBoardItem): string | undefined {
	return item.primaryChatId ? timelineCard(item.primaryChatId)?.picture?.url : undefined;
}

/** Last change in seconds; workflow projections carry none (0). */
export function updatedOf(item: TasksBoardItem): number {
	return 'updatedAt' in item ? item.updatedAt : 0;
}
