// A read dropped by a sign-in or team change is asked again; real failures are not hidden.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ identity: 'somebody' as string | null }));
vi.mock('@openmates/ui/src/services/workspaceQueryCache', () => ({
	getWorkspaceCacheIdentity: () => h.identity,
	WorkspaceCacheDiscardedError: class extends Error {}
}));

import { WorkspaceCacheDiscardedError } from '@openmates/ui/src/services/workspaceQueryCache';
import { droppedBySignOut, readSettled } from './readSettled';

describe('reading while the account settles', () => {
	beforeEach(() => {
		h.identity = 'somebody';
	});

	// contract-test: infrastructure
	it('asks again after a dropped read and gives the value', async () => {
		const read = vi.fn().mockRejectedValueOnce(new WorkspaceCacheDiscardedError()).mockResolvedValue(['a task']);
		await expect(readSettled(read)).resolves.toEqual(['a task']);
		expect(read).toHaveBeenCalledTimes(2);
	});

	// contract-test: infrastructure
	it('reports a real failure at once', async () => {
		const read = vi.fn().mockRejectedValue(new Error('HTTP 500'));
		await expect(readSettled(read)).rejects.toThrow('HTTP 500');
		expect(read).toHaveBeenCalledTimes(1);
	});

	// contract-test: infrastructure
	it('does not ask for ever', async () => {
		const read = vi.fn().mockRejectedValue(new WorkspaceCacheDiscardedError());
		const error = await readSettled(read).catch((e: unknown) => e);
		expect(read).toHaveBeenCalledTimes(4);
		expect(droppedBySignOut(error)).toBe(false);
	});

	// contract-test: infrastructure
	it('asks nothing more once nobody is signed in', async () => {
		h.identity = null;
		const read = vi.fn().mockRejectedValue(new WorkspaceCacheDiscardedError());
		const error = await readSettled(read).catch((e: unknown) => e);
		expect(read).toHaveBeenCalledTimes(1);
		expect(droppedBySignOut(error)).toBe(true);
		expect(droppedBySignOut(new Error('HTTP 500'))).toBe(false);
	});
});
