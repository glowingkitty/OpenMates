import { describe, expect, it, vi } from 'vitest';
import {
	RECONCILE_IDLE_TIMEOUT_MS,
	scheduleEmbedNoticeReconcile,
	type ReconcileScheduleEnv,
} from '../embedNoticeReconcileSchedule';

function fakeEnv(withIdle: boolean) {
	const idle: { run: () => void; timeout: number; cancelled: boolean }[] = [];
	const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
	const env: ReconcileScheduleEnv = {
		requestIdle: withIdle ? (run, options) => idle.push({ run, timeout: options.timeout, cancelled: false }) - 1 : undefined,
		cancelIdle: withIdle ? (handle) => { idle[handle].cancelled = true; } : undefined,
		setTimer: (run, ms) => timers.push({ run, ms, cancelled: false }) - 1,
		clearTimer: (handle) => { timers[handle as number].cancelled = true; },
	};
	return { env, idle, timers };
}

describe('embed notice reconcile on chat open', () => {
	// contract-test: supporting surface=gui.web assertions=chats.open.cache-first-after-reconnect
	it('waits for the opened history and an idle moment instead of starting at the click', () => {
		const { env, idle, timers } = fakeEnv(true);
		const run = vi.fn();
		const cancel = scheduleEmbedNoticeReconcile(run, true, env);
		expect(run).not.toHaveBeenCalled();
		expect(timers).toHaveLength(0);
		expect(idle).toEqual([expect.objectContaining({ timeout: RECONCILE_IDLE_TIMEOUT_MS })]);
		idle[0].run();
		expect(run).toHaveBeenCalledTimes(1);
		cancel();
		expect(idle[0].cancelled).toBe(true);
	});

	// contract-test: supporting surface=gui.web assertions=chats.open.cache-first-after-reconnect
	it('starts nothing for a chat that shows no messages, so a first draft save gets the client', () => {
		const { env, idle, timers } = fakeEnv(true);
		const run = vi.fn();
		scheduleEmbedNoticeReconcile(run, false, env)();
		expect(idle).toHaveLength(0);
		expect(timers).toHaveLength(0);
		expect(run).not.toHaveBeenCalled();
	});

	// contract-test: supporting surface=gui.web assertions=chats.open.cache-first-after-reconnect
	it('cancels a pending reconcile when the open changes before it started', () => {
		const { env, timers } = fakeEnv(false);
		const run = vi.fn();
		const cancel = scheduleEmbedNoticeReconcile(run, true, env);
		expect(timers[0].ms).toBeLessThan(RECONCILE_IDLE_TIMEOUT_MS);
		cancel();
		expect(timers[0].cancelled).toBe(true);
		expect(run).not.toHaveBeenCalled();
	});
});
