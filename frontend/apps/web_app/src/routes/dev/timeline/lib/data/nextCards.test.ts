// contract-test-file: tooling
/** Unit tests of the "Next" cards: what is listed, in which order, and the wording of the time. */
import { describe, expect, it } from 'vitest';
import type { UserTaskViewModel, WorkflowSummary } from '@repo/ui';
import { nextCards, whenLabel, workflowOrigin, type NextSources, type PendingReminder } from './nextCards';

const NOW = new Date(2026, 11, 24, 12, 0).getTime();
const at = (day: number, hour: number, minute = 0): number => new Date(2026, 11, day, hour, minute).getTime();
const sec = (time: number): number => time / 1000;

const workflow = (over: Partial<WorkflowSummary>): WorkflowSummary => ({
	id: 'w1', title: 'Your week', status: 'active', enabled: true, current_version_id: 'v1',
	trigger_summary: 'weekly at 17:00', next_run_at: sec(at(25, 17)), ...over
});
const task = (over: Partial<UserTaskViewModel>): UserTaskViewModel =>
	({ task_id: 't1', title: 'Book the hotel', status: 'todo', linkedProjectIds: [], primaryChatId: null, dueAt: sec(at(26, 9)), ...over }) as UserTaskViewModel;
const reminder = (over: Partial<PendingReminder>): PendingReminder => ({
	reminder_id: 'r1', prompt_preview: 'Send the invoice', trigger_at: sec(at(28, 10)), target_type: 'new_chat', status: 'pending', ...over
});
const from = (over: Partial<NextSources>): NextSources => ({
	workflows: [], tasks: [], reminders: [], projectById: () => undefined, projectOfChat: () => undefined, stepsOf: () => [], ...over
});

describe('whenLabel', () => {
	// contract-test: tooling
	it('shows the time today, weekday and time within a week, else the date', () => {
		expect(whenLabel(at(24, 18, 30), NOW)).toBe('18:30');
		expect(whenLabel(at(25, 17), NOW)).toBe('Fri 17:00');
		expect(whenLabel(at(26, 7), NOW)).toBe('Sat 7:00');
		expect(whenLabel(at(30, 23, 59), NOW)).toBe('Wed 23:59');
		expect(whenLabel(at(31, 8), NOW)).toBe('Thu 31 Dec');
	});
	// contract-test: tooling
	it('shows no clock time for a plain date', () => {
		expect(whenLabel(at(24, 0), NOW, true)).toBe('Today');
		expect(whenLabel(at(28, 0), NOW, true)).toBe('Mon 28 Dec');
	});
});

describe('workflowOrigin', () => {
	// contract-test: tooling
	it('names the rhythm only when the server knows it', () => {
		const friday = at(25, 17);
		expect(workflowOrigin(workflow({}), friday)).toBe('Workflow, on Fridays');
		expect(workflowOrigin(workflow({ trigger_summary: 'daily at 07:00' }), friday)).toBe('Workflow, every day');
		expect(workflowOrigin(workflow({ trigger_summary: 'once' }), friday)).toBe('Workflow');
		expect(workflowOrigin(workflow({ trigger_summary: null }), friday)).toBe('Workflow');
	});
});

describe('pictures', () => {
	const picture = (over: Partial<NextSources>) => nextCards(from(over), NOW)[0].picture?.drawn;
	// contract-test: tooling
	it('draws the steps of a workflow, or its description while they are not known', () => {
		expect(picture({ workflows: [workflow({})], stepsOf: () => ['Weather', 'Rain expected?'] })).toEqual({
			layout: 'steps', heading: 'Your week', rows: [{ cells: ['Weather'] }, { cells: ['Rain expected?'] }], tint: 'w1'
		});
		expect(picture({ workflows: [workflow({ description: 'Looks at the week. Writes it down.' })] })).toEqual({
			layout: 'text', heading: 'Your week', rows: [{ cells: ['Looks at the week'] }, { cells: ['Writes it down'] }], tint: 'w1'
		});
	});
	// contract-test: tooling
	it('draws title and note of a task in the tint of its project', () => {
		expect(picture({ tasks: [task({ description: '- [ ] Two rooms\n- Near the station', linkedProjectIds: ['p1'] })] })).toEqual({
			layout: 'text', heading: 'Book the hotel', rows: [{ cells: ['Two rooms'] }, { cells: ['Near the station'] }], tint: 'p1'
		});
	});
	// contract-test: tooling
	it('draws the words of a reminder, and nothing for an unreadable one', () => {
		expect(picture({ reminders: [reminder({})] })).toEqual({ layout: 'text', heading: 'Send the invoice', tint: 'r1' });
		expect(picture({ reminders: [reminder({ prompt_preview: '[Encrypted]' })] })).toBeUndefined();
	});
});

describe('nextCards', () => {
	// contract-test: tooling
	it('lists all kinds, soonest first, each pointing to the real thing', () => {
		const cards = nextCards(from({ workflows: [workflow({})], tasks: [task({})], reminders: [reminder({})] }), NOW);
		expect(cards.map((c) => [c.source, c.sourceId, c.when, c.origin])).toEqual([
			['workflow_run', 'w1', 'Fri 17:00', 'Workflow, on Fridays'],
			['task', 't1', 'Sat 9:00', 'Task'],
			['reminder', 'r1', 'Mon 10:00', 'Reminder']
		]);
		expect(cards.every((c) => c.state === 'next')).toBe(true);
	});
	// contract-test: tooling
	it('leaves out paused workflows, workflows without a plan, done and undated tasks, and what is over', () => {
		const cards = nextCards(from({
			workflows: [workflow({ enabled: false }), workflow({ next_run_at: null }), workflow({ next_run_at: sec(at(24, 11)) })],
			tasks: [task({ status: 'done' }), task({ dueAt: null }), task({ dueAt: sec(at(23, 9)) })],
			reminders: [reminder({ status: 'fired' }), reminder({ trigger_at: sec(at(24, 11)) })]
		}), NOW);
		expect(cards).toEqual([]);
	});
	// contract-test: tooling
	it('keeps an open task until the end of the day it is due', () => {
		expect(nextCards(from({ tasks: [task({ dueAt: sec(at(24, 9)) })] }), NOW)[0].when).toBe('9:00');
	});
	// contract-test: tooling
	it('reads a due date stored as midnight UTC as that calendar day', () => {
		const [card] = nextCards(from({ tasks: [task({ dueAt: Date.UTC(2026, 11, 28) / 1000 })] }), NOW);
		expect(card.when).toBe('Mon 28 Dec');
		expect(card.time).toBe(at(28, 0));
	});
	// contract-test: tooling
	it('takes the project from the task, or from the chat of the reminder', () => {
		const project = { id: 'p1', name: 'Bakery' };
		const cards = nextCards(from({
			tasks: [task({ linkedProjectIds: ['p1'] })], reminders: [reminder({ target_type: 'existing_chat', target_chat_id: 'c1' })],
			projectById: (id) => (id === 'p1' ? project : undefined), projectOfChat: (id) => (id === 'c1' ? project : undefined)
		}), NOW);
		expect(cards.map((c) => c.project)).toEqual([project, project]);
		expect(cards[1].chatId).toBe('c1');
	});
	// contract-test: tooling
	it('never shows the placeholder of a reminder the server could not open', () => {
		expect(nextCards(from({ reminders: [reminder({ prompt_preview: '[Encrypted]' })] }), NOW)[0].title).toBe('Reminder');
	});
});

// contract-test: tooling
it('a planned workflow shows no program text, in its title, its line or its picture', () => {
	const planned = workflow({ title: 'News for {city}', description: 'Sends {{ $nodes.search_news.output.articles }} to you' });
	const [card] = nextCards(from({ workflows: [planned] }), NOW);
	expect([card.title, card.line]).toEqual(['News for city', 'Sends articles to you']);
	expect(JSON.stringify(card.picture?.drawn?.rows)).not.toMatch(/\{\{|\$nodes/);
});
