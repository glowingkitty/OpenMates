/** Requests of the Projects views stay few: a limit on parallel reads, and one read per file. */
import { describe, expect, it, vi } from 'vitest';
import { limiter, readOnce } from './calmReads';

describe('limiter', () => {
	// contract-test: tooling
	it('never runs more than the limit and finishes all, also after failures', async () => {
		const run = limiter(4);
		let now = 0;
		let peak = 0;
		const job = (i: number) => async () => {
			peak = Math.max(peak, ++now);
			await new Promise((r) => setTimeout(r, 1));
			now -= 1;
			if (i % 5 === 0) throw new Error('no');
			return i;
		};
		const all = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => run(job(i))));
		expect(peak).toBe(4);
		expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(24);
		await expect(run(job(1))).resolves.toBe(1);
	});
});

describe('limiter order', () => {
	// contract-test: tooling
	it('lets what is on the screen go before the waiting ones', async () => {
		const run = limiter(1);
		const order: string[] = [];
		const job = (name: string) => async () => void order.push(name);
		await Promise.all([run(job('a')), run(job('b')), run(job('c')), run(job('shown'), true)]);
		expect(order).toEqual(['a', 'shown', 'b', 'c']);
	});
});

describe('limiter with a gap', () => {
	// contract-test: tooling
	it('spreads the starts', async () => {
		vi.useFakeTimers();
		try {
			const run = limiter(4, 250);
			const starts: number[] = [];
			const all = Promise.all(Array.from({ length: 41 }, () => run(async () => starts.push(Date.now()))));
			await vi.runAllTimersAsync();
			await all;
			const peak = Math.max(...starts.map((s) => starts.filter((t) => t >= s && t < s + 1000).length));
			expect(peak).toBe(4);
			expect(starts[40] - starts[0]).toBe(10_000);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('readOnce', () => {
	// contract-test: tooling
	it('asks once per key', async () => {
		const once = readOnce<number>(1000);
		const read = vi.fn(async () => 7);
		expect(await Promise.all([once('a', read), once('a', read)])).toEqual([7, 7]);
		await once('b', read);
		expect(read).toHaveBeenCalledTimes(2);
		once.clear();
		await once('a', read);
		expect(read).toHaveBeenCalledTimes(3);
	});

	// contract-test: tooling
	it('asks again after a failure, but not at once', async () => {
		let time = 0;
		const once = readOnce<number>(1000, () => time);
		const read = vi.fn(async (): Promise<number> => Promise.reject(new Error('no')));
		await expect(once('a', read)).rejects.toThrow('no');
		await expect(once('a', read)).rejects.toThrow('no');
		expect(read).toHaveBeenCalledTimes(1);
		time = 1000;
		await expect(once('a', async () => 7)).resolves.toBe(7);
	});
});
