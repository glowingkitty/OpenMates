/** Wording of the morning and evening summary (English only for now, see CONTRACT.md decision 2). */
import type { QuietTimes } from '../data/myDaysTime';

export type Which = 'morning' | 'evening';

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { weekday: 'long' });

export const S = {
	myDays: 'My days',
	back: 'Back',
	title: { morning: 'While you slept', evening: 'Your day' } satisfies Record<Which, string>,
	waiting: { morning: 'Waiting for you', evening: 'Can wait until tomorrow' } satisfies Record<Which, string>,
	today: 'Today',
	/** A date without a clock time says nothing more under the heading Today. */
	planned: (when: string | undefined, title: string) => (when && when !== 'Today' ? `${when} ${title}` : title),
	night: (quiet: QuietTimes) => `${quiet.start} to ${quiet.end}`,
	/** "Thursday, 24 December" */
	day: (time: number) => `${WEEKDAY.format(time)}, ${DAY.format(time)}`,
	questions: (count: number, which: Which) =>
		`${count === 1 ? 'One question' : `${count} questions`} for ${which === 'evening' ? 'tomorrow' : 'you'}`,
	nothing: 'No chat finished in this time.',
	loading: 'Loading your chats…',
	textsFailed: 'Some texts could not be read on this device.'
};
