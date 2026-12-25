// contract-test-file: tooling
/** When a workflow runs, in the time of the device that shows it. */
import { describe, expect, it } from 'vitest';
import { whenLabel } from '../data/nextCards';
import { scheduleWords, summaryWords } from './schedule';

const WINTER = Date.UTC(2026, 11, 25, 10); // a Friday
const SUMMER = Date.UTC(2026, 6, 1, 10);
const daily = { type: 'daily', time: '07:00', timezone: 'Europe/Berlin' };
const weekly = (time: string, ...weekdays: string[]) => ({ type: 'weekly', time, weekdays, timezone: 'Europe/Berlin' });

describe('the time of the workflow in the time of the device', () => {
	it.each([
		[daily, WINTER, 'Europe/Berlin', 'Every day, 7:00'],
		[daily, SUMMER, 'Europe/Berlin', 'Every day, 7:00'],
		[daily, WINTER, 'UTC', 'Every day, 6:00'],
		[daily, SUMMER, 'UTC', 'Every day, 5:00'],
		[daily, WINTER, 'Asia/Kolkata', 'Every day, 11:30'],
		[daily, WINTER, 'America/New_York', 'Every day, 1:00'],
		[{ type: 'daily', time: '07:00' }, WINTER, 'Europe/Berlin', 'Every day, 8:00'],
		[weekly('17:00', 'friday'), WINTER, 'Europe/Berlin', 'Every week, Friday 17:00'],
		[weekly('17:00', 'thursday', 'monday'), WINTER, 'Europe/Berlin', 'Every week, Monday, Thursday 17:00'],
		[weekly('03:00', 'monday'), WINTER, 'America/New_York', 'Every week, Sunday 21:00'],
		[weekly('23:00', 'sunday'), WINTER, 'Asia/Tokyo', 'Every week, Monday 7:00'],
		[weekly('08:00', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'), WINTER, 'Europe/Berlin', 'Every day, 8:00'],
		[{ type: 'hourly', minute: 5 }, WINTER, 'UTC', 'Every hour'],
		[{ type: 'daily', time: '07:00', timezone: 'Nowhere/Land' }, WINTER, 'UTC', 'Every day'],
		[{ type: 'once', at: '2026-12-31T18:00:00+01:00' }, WINTER, 'UTC', 'Once, 31 Dec 2026, 17:00'],
		[{ type: 'once', at: '2026-12-31T18:00', timezone: 'Europe/Berlin' }, WINTER, 'UTC', 'Once, 31 Dec 2026, 17:00'],
		[{ type: 'once', at: 'soon' }, WINTER, 'UTC', ''],
		[undefined, WINTER, 'UTC', '']
	])('%o', (schedule, now, device, words) => expect(scheduleWords(schedule, now, device)).toBe(words));
});

it.each([
	['daily at 07:00', WINTER / 1000, 'Every day, 11:00'],
	['daily at 07:00', null, 'Every day'],
	['weekly at 17:00', WINTER / 1000, 'Every week, 11:00'],
	['monthly', null, 'Every month'],
	['webhook', null, undefined]
])('the list shows the time of the next run, never one of another zone: %s', (summary, next, words) => {
	expect(summaryWords(summary, next, 'Europe/Berlin')).toBe(words);
});

it('the card of the next run and the page say the same time when device and workflow have different zones', () => {
	// 7:00 in Kolkata is 1:30 UTC; no usual test machine lives there.
	const run = Date.UTC(2026, 11, 26, 1, 30);
	const card = whenLabel(run, WINTER).split(' ').at(-1);
	expect(scheduleWords({ type: 'daily', time: '07:00', timezone: 'Asia/Kolkata' }, WINTER)).toBe(`Every day, ${card}`);
	expect(summaryWords('daily at 07:00', run / 1000)).toBe(`Every day, ${card}`);
	expect(card).not.toBe('7:00');
});
