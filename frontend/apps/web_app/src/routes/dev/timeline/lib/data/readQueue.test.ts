// contract-test-file: tooling
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadQueue } from './readQueue';

const RULES = { atOnce: 3, gapMs: 250, restMs: 5000, maxRestMs: 20_000, needsRest: (e: unknown) => (e as Error).message !== 'refused' };

/** A job that notes when it started and ends when told. */
function job(name: string, started: string[]) {
	let end: (value: string) => void = () => undefined;
	let fail: (reason: Error) => void = () => undefined;
	const result = new Promise<string>((resolve, reject) => {
		end = resolve;
		fail = reject;
	});
	const run = (): Promise<string> => {
		started.push(name);
		return result;
	};
	return { run, end: () => end(name), fail: () => fail(new Error(name)) };
}

describe('ReadQueue', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it('runs three at a time, with a gap, the last asked first', async () => {
		const started: string[] = [];
		const queue = new ReadQueue(RULES);
		const jobs = ['a', 'b', 'c', 'd', 'e'].map((n) => job(n, started));
		const results = jobs.map((j) => queue.add(j.run));
		expect(started).toEqual(['a']);
		await vi.advanceTimersByTimeAsync(249);
		expect(started).toEqual(['a']);
		await vi.advanceTimersByTimeAsync(2000);
		expect(started).toEqual(['a', 'e', 'd']);
		jobs[4].end();
		await vi.advanceTimersByTimeAsync(0);
		expect(started).toEqual(['a', 'e', 'd', 'c']);
		await expect(results[4]).resolves.toBe('e');
	});

	it('shares one run between equal keys', async () => {
		const started: string[] = [];
		const queue = new ReadQueue(RULES);
		const one = job('one', started);
		const both = [queue.add(one.run, undefined, 'chat'), queue.add(one.run, undefined, 'chat')];
		one.end();
		await expect(Promise.all(both)).resolves.toEqual(['one', 'one']);
		expect(started).toEqual(['one']);
	});

	it('never starts what nobody waits for any more, but keeps what one still wants', async () => {
		const started: string[] = [];
		const queue = new ReadQueue(RULES);
		void queue.add(job('first', started).run);
		const gone = new AbortController();
		const alone = queue.add(job('alone', started).run, gone.signal, 'alone');
		const left = queue.add(job('shared', started).run, gone.signal, 'shared');
		void queue.add(job('shared', started).run, undefined, 'shared');
		gone.abort();
		await expect(alone).resolves.toBeUndefined();
		await expect(left).resolves.toBeUndefined();
		await vi.advanceTimersByTimeAsync(2000);
		expect(started).toEqual(['first', 'shared']);
	});

	it('starts nothing while it is held', async () => {
		const started: string[] = [];
		const queue = new ReadQueue(RULES);
		queue.hold(400);
		void queue.add(job('a', started).run);
		await vi.advanceTimersByTimeAsync(399);
		expect(started).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(started).toEqual(['a']);
	});

	it('gives the server a rest after a failure, longer after the next one', async () => {
		const started: string[] = [];
		const queue = new ReadQueue(RULES);
		const [a, b, c] = ['a', 'b', 'c'].map((n) => job(n, started));
		const first = queue.add(a.run);
		a.fail();
		await expect(first).rejects.toThrow('a');
		const second = expect(queue.add(b.run)).rejects.toThrow('b');
		await vi.advanceTimersByTimeAsync(4999);
		expect(started).toEqual(['a']);
		await vi.advanceTimersByTimeAsync(1);
		b.fail();
		await second;
		void queue.add(c.run);
		await vi.advanceTimersByTimeAsync(9999);
		expect(started).toEqual(['a', 'b']);
		await vi.advanceTimersByTimeAsync(1);
		expect(started).toEqual(['a', 'b', 'c']);
	});

	it('goes on after a refusal', async () => {
		const started: string[] = [];
		const queue = new ReadQueue(RULES);
		const refused = job('refused', started);
		const first = queue.add(refused.run);
		refused.fail();
		await expect(first).rejects.toThrow('refused');
		void queue.add(job('next', started).run);
		await vi.advanceTimersByTimeAsync(250);
		expect(started).toEqual(['refused', 'next']);
	});
});
