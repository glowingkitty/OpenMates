/**
 * Cards of the "Next" section, put together from what the account really has: the next planned
 * run of each active workflow, open tasks with a due date, and pending reminders. Pure
 * functions; loading is in `next.svelte.ts`. Wording as in the design ("Fri 17:00",
 * "Workflow, on Fridays", "Reminder"). Service times are in seconds, card times in ms.
 */
import type { UserTaskViewModel, WorkflowSummary } from '@repo/ui';
import type { DrawnPicture, ProjectRef, TimelineCard } from '../core/types';
import { sentences, shorten } from '../pictures/answer/words';
import { S } from './nextStrings';

/** One entry of GET /v1/settings/reminders. */
export interface PendingReminder {
	reminder_id: string;
	/** First 100 characters of the reminder's text. */
	prompt_preview: string;
	trigger_at: number;
	target_type: string;
	target_chat_id?: string | null;
	status: string;
}

export interface NextSources {
	workflows: WorkflowSummary[];
	tasks: UserTaskViewModel[];
	reminders: PendingReminder[];
	projectById(id: string): ProjectRef | undefined;
	projectOfChat(chatId: string): ProjectRef | undefined;
	/** Names of the steps of a workflow, once they are read. */
	stepsOf(workflowId: string): string[];
}

const DAY_S = 86_400;
/** What the server sends when it could not open a reminder's text. */
const UNREADABLE = '[Encrypted]';

const LOCALE = 'en-GB';
const CLOCK = new Intl.DateTimeFormat(LOCALE, { hour: '2-digit', minute: '2-digit' });
const WEEKDAY_SHORT = new Intl.DateTimeFormat(LOCALE, { weekday: 'short' });
const WEEKDAY_LONG = new Intl.DateTimeFormat(LOCALE, { weekday: 'long' });
const DAY_MONTH = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'short' });

const startOfDay = (time: number): number => new Date(time).setHours(0, 0, 0, 0);
const daysAhead = (time: number, now: number): number =>
	Math.round((startOfDay(time) - startOfDay(now)) / (DAY_S * 1000));
const dateLabel = (time: number): string => {
	const d = new Date(time);
	return `${WEEKDAY_SHORT.format(d)} ${DAY_MONTH.format(d)}`;
};

/** Pill on the card: "18:30" today, "Fri 17:00" within a week, else "Mon 28 Dec". */
export function whenLabel(time: number, now: number, dateOnly = false): string {
	const days = daysAhead(time, now);
	if (dateOnly) return days === 0 ? S.today : dateLabel(time);
	const d = new Date(time);
	if (days === 0) return CLOCK.format(d);
	if (days > 0 && days < 7) return `${WEEKDAY_SHORT.format(d)} ${CLOCK.format(d)}`;
	return dateLabel(time);
}

/** "Workflow, on Fridays", from the server's trigger summary ("weekly at 17:00"). */
export function workflowOrigin(workflow: WorkflowSummary, time: number): string {
	switch (workflow.trigger_summary?.split(' ')[0]) {
		case 'hourly':
			return S.workflowHourly;
		case 'daily':
			return S.workflowDaily;
		case 'weekly':
			return S.workflowWeekly(WEEKDAY_LONG.format(new Date(time)));
		case 'monthly':
			return S.workflowMonthly;
		default:
			return S.workflow;
	}
}

/**
 * A due date without a clock time is stored as midnight UTC; it means that calendar day, so it
 * becomes local midnight of the same date (never the evening before).
 */
function dueTime(dueAt: number): { time: number; dateOnly: boolean } {
	if (dueAt % DAY_S !== 0) return { time: dueAt * 1000, dateOnly: false };
	const d = new Date(dueAt * 1000);
	return { time: new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime(), dateOnly: true };
}

/** Room of a drawn picture: a heading, and rows of one line each. */
const HEADING = 60;
const ROW = 38;
const ROWS = 6;

function drawing(layout: DrawnPicture['layout'], heading: string, lines: string[], tint: string): TimelineCard['picture'] {
	const rows = lines.slice(0, ROWS).map((line) => ({ cells: [shorten(line, ROW)] }));
	return { kind: 'text', drawn: { layout, heading: shorten(heading, HEADING), ...(rows.length ? { rows } : {}), tint } };
}

/** The lines of a note: its own list points or lines, else its sentences. */
function noteLines(note: string): string[] {
	const lines = note.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|#+)\s+(?:\[[ x]\]\s+)?/i, '').trim()).filter(Boolean);
	return lines.length > 1 ? lines : sentences(lines[0] ?? '');
}

function workflowCard(workflow: WorkflowSummary, now: number, from: NextSources): TimelineCard | undefined {
	const time = (workflow.next_run_at ?? 0) * 1000;
	if (!workflow.enabled || time <= now) return undefined;
	const steps = from.stepsOf(workflow.id);
	const about = workflow.description?.trim() ?? '';
	return {
		id: `next-wf-${workflow.id}`,
		source: 'workflow_run',
		state: 'next',
		title: workflow.title,
		time,
		line: about || undefined,
		picture: steps.length
			? drawing('steps', workflow.title, steps, workflow.id)
			: drawing('text', workflow.title, noteLines(about), workflow.id),
		when: whenLabel(time, now),
		origin: workflowOrigin(workflow, time),
		sourceId: workflow.id
	};
}

/** Open tasks stay until the end of the day they are due; older ones are on the task board only. */
function taskCard(task: UserTaskViewModel, now: number, from: NextSources): TimelineCard | undefined {
	if (!task.dueAt || task.status === 'done') return undefined;
	const { time, dateOnly } = dueTime(task.dueAt);
	if (time < startOfDay(now)) return undefined;
	const projectId = task.linkedProjectIds[0];
	return {
		id: `next-task-${task.task_id}`,
		source: 'task',
		state: 'next',
		title: task.title,
		picture: drawing('text', task.title, noteLines(task.description ?? ''), projectId ?? task.task_id),
		project: projectId ? from.projectById(projectId) : undefined,
		chatId: task.primaryChatId ?? undefined,
		time,
		when: whenLabel(time, now, dateOnly),
		origin: S.task,
		sourceId: task.task_id
	};
}

function reminderCard(reminder: PendingReminder, now: number, from: NextSources): TimelineCard | undefined {
	const time = reminder.trigger_at * 1000;
	if (reminder.status !== 'pending' || time <= now) return undefined;
	const text = reminder.prompt_preview.trim();
	const chatId = reminder.target_chat_id ?? undefined;
	const readable = text && text !== UNREADABLE ? text : '';
	const project = chatId ? from.projectOfChat(chatId) : undefined;
	return {
		id: `next-rem-${reminder.reminder_id}`,
		source: 'reminder',
		state: 'next',
		title: readable || S.reminder,
		picture: readable ? drawing('text', readable, [], project?.id ?? reminder.reminder_id) : undefined,
		project,
		chatId,
		time,
		// Reminders for a saved event are set by the app itself, so only the others say this.
		line: reminder.target_type === 'embed' ? undefined : S.wantedReminder,
		when: whenLabel(time, now),
		origin: S.reminder,
		sourceId: reminder.reminder_id
	};
}

/** Everything that comes next, soonest first. */
export function nextCards(from: NextSources, now: number): TimelineCard[] {
	return [
		...from.workflows.map((w) => workflowCard(w, now, from)),
		...from.tasks.map((t) => taskCard(t, now, from)),
		...from.reminders.map((r) => reminderCard(r, now, from))
	]
		.filter((card): card is TimelineCard => card !== undefined)
		.sort((a, b) => a.time - b.time || a.title.localeCompare(b.title));
}
