// contract-test-file: tooling
/** A shared result repeats refused reads, keeps what arrived, and gives up after its limit. */
import { describe, expect, it, vi } from 'vitest';
import { loadChildrenWithRetry } from './childEmbedRetry';

const ids = ['a', 'b', 'c', 'd', 'e'];
const run = (load: (id: string) => Promise<string | null>, retryLimit: number, wait = vi.fn(async () => {})) =>
	({ wait, result: loadChildrenWithRetry({ ids, concurrency: 4, retryLimit, load, isCurrent: () => true, wait, onProgress: () => {} }) });

describe('loadChildrenWithRetry', () => {
	it('gets the refused first group on the next attempt and reads nothing twice', async () => {
		let refused = 4;
		const load = vi.fn(async (id: string) => (refused-- > 0 ? null : id));
		const { result, wait } = run(load, 8);
		expect(await result).toEqual(ids);
		expect(wait).toHaveBeenCalledTimes(1);
		expect(load.mock.calls.filter(([id]) => id === 'e')).toHaveLength(1);
	});

	it('gives up after the limit when a result never arrives', async () => {
		const load = vi.fn(async (id: string) => (id === 'c' ? null : id));
		const { result, wait } = run(load, 8);
		expect(await result).toEqual(['a', 'b', 'd', 'e']);
		expect(wait).toHaveBeenCalledTimes(8);
		expect(load.mock.calls.filter(([id]) => id === 'c')).toHaveLength(9);
	});
});
