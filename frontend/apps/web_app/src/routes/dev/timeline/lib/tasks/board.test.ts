// contract-test-file: tooling
/** The Done column: when "Show earlier" is offered, and when "No tasks yet" is true. */
import { describe, expect, it } from 'vitest';
import { doneColumn, hasNoTasks } from './board';

const NOW = new Date(2026, 11, 24, 15, 0);
const seconds = (day: number): number => new Date(2026, 11, day, 9, 0).getTime() / 1000;
const today = { id: 'today', at: seconds(24) };
const older = { id: 'older', at: seconds(20) };
const at = (task: { at: number }): number => task.at;

describe('doneColumn', () => {
	it('offers nothing earlier when there are no tasks', () => {
		expect(doneColumn([], false, at, NOW)).toEqual({ list: [], hasEarlier: false, showsAll: false });
	});

	it('offers nothing earlier when every task was finished today', () => {
		expect(doneColumn([today], false, at, NOW)).toEqual({ list: [today], hasEarlier: false, showsAll: false });
	});

	it('offers the earlier ones when only older tasks are finished', () => {
		expect(doneColumn([older], false, at, NOW)).toEqual({ list: [], hasEarlier: true, showsAll: false });
	});

	it('keeps the button while the earlier ones are shown, so that one can go back', () => {
		expect(doneColumn([today, older], true, at, NOW)).toEqual({ list: [today, older], hasEarlier: true, showsAll: true });
	});

	it('goes back to today when the last earlier task is gone', () => {
		expect(doneColumn([today], true, at, NOW)).toEqual({ list: [today], hasEarlier: false, showsAll: false });
	});

	it('counts a finished run without a time as earlier', () => {
		expect(doneColumn([{ at: 0 }], false, at, NOW).hasEarlier).toBe(true);
	});
});

describe('hasNoTasks', () => {
	it('is true only when every column is empty', () => {
		expect(hasNoTasks([], [], [])).toBe(true);
	});

	it('is not true for an account with only older finished tasks', () => {
		expect(hasNoTasks([], [], [older])).toBe(false);
	});
});
