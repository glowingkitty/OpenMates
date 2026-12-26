/**
 * All visible texts of the "Next" section. Whole sentences with placeholders, so they can move
 * into the app's translations unchanged.
 */
export const S = {
	today: 'Today',
	workflow: 'Workflow',
	workflowHourly: 'Workflow, every hour',
	workflowDaily: 'Workflow, every day',
	workflowWeekly: (weekday: string) => `Workflow, on ${weekday}s`,
	workflowMonthly: 'Workflow, every month',
	task: 'Task',
	reminder: 'Reminder',
	wantedReminder: 'You wanted a reminder',
	failed: {
		// A plain sentence: the reason (such as a status code) goes to the console only.
		workflows: () => "Workflows can't be loaded right now.",
		tasks: () => "Tasks can't be loaded right now.",
		reminders: () => "Reminders can't be loaded right now."
	},
	refused: 'the server refused the list',
	stripTitle: (when: string, title: string) => `${when} ${title}`.trim(),
	more: (n: number) => `+${n}`,
	showAll: 'Show all that comes next'
};
