// contract-test-file: tooling
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReadQueue } from './readQueue';

const RULES = { atOnce: 3, gapMs: 250, early: 0, restMs: 5000, maxRestMs: 20_000, needsRest: (e: unknown) => (e as Error).message !== 'refused' };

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

	it('starts what cannot wait first, as it is at that moment', async () => {
		const started: string[] = [];
		const queue = new ReadQueue(RULES);
		const onScreen = new Set(['b', 'c']);
		const jobs = ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => job(n, started));
		for (const [i, n] of ['a', 'b', 'c', 'd', 'e', 'f'].entries()) {
			void queue.add(jobs[i].run, undefined, n, () => !onScreen.has(n));
			jobs[i].end();
		}
		await vi.advanceTimersByTimeAsync(250);
		expect(started).toEqual(['a', 'c']);
		// The person scrolled.
		onScreen.clear();
		onScreen.add('d');
		await vi.advanceTimersByTimeAsync(2000);
		expect(started).toEqual(['a', 'c', 'd', 'f', 'e', 'b']);
	});

	it('does not let a job wait that one of two cannot wait for', async () => {
		const started: string[] = [];
		const queue = new ReadQueue(RULES);
		for (const n of ['first', 'shared', 'last']) void queue.add(job(n, started).run, undefined, n, () => true);
		void queue.add(job('shared', started).run, undefined, 'shared');
		void queue.add(job('later', started).run, undefined, 'later', () => true);
		await vi.advanceTimersByTimeAsync(250);
		expect(started).toEqual(['first', 'shared']);
	});

	it('starts a few of what cannot wait early, and the others make up for it', async () => {
		const started: string[] = [];
		const queue = new ReadQueue({ ...RULES, early: 2 });
		const add = (n: string, waits: boolean): void => {
			const one = job(n, started);
			void queue.add(one.run, undefined, n, () => waits);
			one.end();
		};
		for (const n of ['far1', 'far2']) add(n, true);
		for (const n of ['a', 'b', 'c', 'd']) add(n, false);
		await vi.advanceTimersByTimeAsync(0);
		expect(started).toEqual(['far1', 'a', 'b']);
		await vi.advanceTimersByTimeAsync(250);
		expect(started).toEqual(['far1', 'a', 'b', 'd']);
		await vi.advanceTimersByTimeAsync(250);
		expect(started).toEqual(['far1', 'a', 'b', 'd', 'c']);
		// Five starts belong to 1250 ms.
		await vi.advanceTimersByTimeAsync(749);
		expect(started).toHaveLength(5);
		await vi.advanceTimersByTimeAsync(1);
		expect(started).toEqual(['far1', 'a', 'b', 'd', 'c', 'far2']);
	});

	it('keeps to 16 early starts plus four a second in every window, and rests when the server is unwell', async () => {
		const EARLY = 16;
		const PER_SECOND = 4;
		const starts: number[] = [];
		const queue = new ReadQueue({ ...RULES, gapMs: 1000 / PER_SECOND, early: EARLY });
		const read = async (): Promise<void> => void starts.push(Date.now());
		for (let i = 0; i < 40; i++) void queue.add(read);
		await vi.advanceTimersByTimeAsync(3000);
		// The first start is one of the usual ones.
		expect(starts.filter((at) => at === starts[0])).toHaveLength(EARLY + 1);
		for (const [i, from] of starts.entries()) {
			for (const [j, to] of starts.entries()) {
				if (j >= i) expect(j - i + 1).toBeLessThanOrEqual(EARLY + 1 + ((to - from) / 1000) * PER_SECOND);
			}
		}
		const late = starts.slice(EARLY + 1);
		expect(late.map((at, i) => at - (late[i - 1] ?? starts[0])), 'four a second again').toEqual(late.map(() => 250));

		// Long enough for all early starts to be free again.
		await vi.advanceTimersByTimeAsync(20_000);
		expect(starts).toHaveLength(40);
		const unwell = queue.add(() => Promise.reject(new Error('unwell')));
		await expect(unwell).rejects.toThrow('unwell');
		for (let i = 0; i < 5; i++) void queue.add(read);
		await vi.advanceTimersByTimeAsync(4999);
		expect(starts, 'no early start while the server rests').toHaveLength(40);
		await vi.advanceTimersByTimeAsync(1);
		expect(starts).toHaveLength(45);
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
