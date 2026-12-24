// contract-test-file: tooling
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
	MAX_FAILURES,
	PATIENCE_MS,
	SenderChangedError,
	SettingsLoadingError,
	UnfinishedCheckError,
	sendUntilChecked,
	untilFinished,
	type SendTry
} from './checkAgain';

const named = (name: string, message = 'x'): Error => Object.assign(new Error(message), { name });
const REST_MS = 150;

/** The app keeps the result of a check for the same words, also a failed one, until it is dropped. */
function app(outcomes: (Error | string)[]) {
	let stored: Promise<string> | null = null;
	let checks = 0;
	const check = (): Promise<string> => {
		stored ??= (async () => {
			const next = outcomes[Math.min(checks++, outcomes.length - 1)];
			if (next instanceof Error) throw next;
			return next;
		})();
		return stored;
	};
	const conditions = {
		ready: vi.fn(async () => undefined),
		afresh: vi.fn(async () => {
			stored = null;
			await new Promise((resolve) => setTimeout(resolve, REST_MS));
		}),
		note: vi.fn()
	};
	return { check, conditions, checks: () => checks };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test('a failed try is never handed back: the next one checks again', async () => {
	const { check, conditions, checks } = app([new Error('Private data detection was reset'), 'found']);
	const result = untilFinished(check, conditions);
	await vi.runAllTimersAsync();
	await expect(result).resolves.toBe('found');
	expect(checks()).toBe(2);
});

test('settings that keep arriving do not use up the tries', async () => {
	const many = [named('WebPIIResetError'), named('PrivacySendContextChangedError'), new SettingsLoadingError()];
	const { check, conditions, checks } = app([...many, ...many, 'found']);
	const result = untilFinished(check, conditions);
	await vi.runAllTimersAsync();
	await expect(result).resolves.toBe('found');
	expect(checks()).toBe(many.length * 2 + 1);
	expect(conditions.ready).toHaveBeenCalledTimes(many.length * 2 + 1);
});

test('a check that fails for another reason ends after a few tries', async () => {
	const { check, conditions, checks } = app([new Error('no model')]);
	const result = expect(untilFinished(check, conditions)).rejects.toBeInstanceOf(UnfinishedCheckError);
	await vi.runAllTimersAsync();
	await result;
	expect(checks()).toBe(MAX_FAILURES);
});

test('settings that never come to rest end in the message, not in a send', async () => {
	const { check, conditions } = app([named('WebPIIResetError')]);
	const started = Date.now();
	const result = expect(untilFinished(check, conditions)).rejects.toBeInstanceOf(UnfinishedCheckError);
	await vi.runAllTimersAsync();
	await result;
	expect(Date.now() - started).toBeGreaterThanOrEqual(PATIENCE_MS);
	expect(Date.now() - started).toBeLessThan(PATIENCE_MS + 2 * REST_MS);
});

test('without settings nothing is checked and nothing passes', async () => {
	const { check, conditions, checks } = app(['found']);
	conditions.ready.mockImplementation(async (withinMs?: number): Promise<undefined> => {
		await new Promise((resolve) => setTimeout(resolve, withinMs));
		throw new SettingsLoadingError();
	});
	const result = expect(untilFinished(check, conditions)).rejects.toBeInstanceOf(UnfinishedCheckError);
	await vi.runAllTimersAsync();
	await result;
	expect(checks()).toBe(0);
});

const SENT: SendTry = { accepted: true, unfinished: false, moved: false };
const UNFINISHED: SendTry = { accepted: false, unfinished: true, moved: true };

/** The team that is active; `switchesDuring` is the wait in which the person changes it. */
function sender(tries: SendTry[], switchesDuring?: 'ready' | 'afresh') {
	let team = 'mine';
	const sentAs: string[] = [];
	const wait = (name: 'ready' | 'afresh') =>
		vi.fn(async () => {
			await new Promise((resolve) => setTimeout(resolve, REST_MS));
			if (name === switchesDuring) team = 'other';
		});
	const send = vi.fn(async () => {
		sentAs.push(team);
		return tries[Math.min(sentAs.length, tries.length) - 1];
	});
	const conditions = { ready: wait('ready'), afresh: wait('afresh'), sameSender: () => team === 'mine', note: vi.fn() };
	return { send, conditions, sentAs };
}

test('an unfinished check is followed by the whole send path again', async () => {
	const { send, conditions, sentAs } = sender([UNFINISHED, UNFINISHED, SENT]);
	const result = sendUntilChecked(send, conditions);
	await vi.runAllTimersAsync();
	await expect(result).resolves.toBe(true);
	expect(sentAs).toEqual(['mine', 'mine', 'mine']);
});

test.each([
	['ready', 0],
	['afresh', 1]
] as const)('another team or account during the wait (%s): the message is not sent for it', async (wait, before) => {
	const { send, conditions, sentAs } = sender([UNFINISHED, SENT], wait);
	const result = expect(sendUntilChecked(send, conditions)).rejects.toBeInstanceOf(SenderChangedError);
	await vi.runAllTimersAsync();
	await result;
	expect(sentAs).toEqual(Array(before).fill('mine'));
});

test('a refusal for another reason is not tried again', async () => {
	const { send, conditions } = sender([{ accepted: false, unfinished: false, moved: false }]);
	const result = sendUntilChecked(send, conditions);
	await vi.runAllTimersAsync();
	await expect(result).resolves.toBe(false);
	expect(send).toHaveBeenCalledTimes(1);
});

test('sending ends in the message too when the check never finishes', async () => {
	const started = Date.now();
	const { send, conditions } = sender([UNFINISHED]);
	const result = expect(sendUntilChecked(send, conditions)).rejects.toBeInstanceOf(UnfinishedCheckError);
	await vi.runAllTimersAsync();
	await result;
	expect(Date.now() - started).toBeLessThan(PATIENCE_MS + 2 * REST_MS);
	const { send: failing, conditions: same } = sender([{ ...UNFINISHED, moved: false }]);
	const refused = expect(sendUntilChecked(failing, same)).rejects.toBeInstanceOf(UnfinishedCheckError);
	await vi.runAllTimersAsync();
	await refused;
	expect(failing).toHaveBeenCalledTimes(MAX_FAILURES);
});
