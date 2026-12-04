// contract-test-file: infrastructure
/**
 * Live unit borrow policy: server frames wait for a busy shared client instead of being
 * dropped, while user calls keep the short bound their callers retry.
 */
import { describe, expect, it } from 'vitest';
import { createLiveItemHandlers, FRAME_BORROW_TIMEOUT_MS, type LiveItemDeps } from '../liveItemUnit';
import type { LiveItemBinding } from '../liveItemProtocol';

function handlers(timeouts: number[]) {
	const deps: LiveItemDeps = {
		borrow: async (_principal, _signal, timeoutMs) => {
			timeouts.push(timeoutMs);
			return 'busy';
		},
	};
	const binding = { live_is_frame: () => true } as unknown as LiveItemBinding;
	return createLiveItemHandlers(binding, 'connection', 'principal', deps, new AbortController().signal,
		(call) => call());
}

describe('live unit borrow wait', () => {
	it('lets a server frame wait for a busy core much longer than a user call', async () => {
		const timeouts: number[] = [];
		const live = handlers(timeouts);
		const signal = new AbortController().signal;
		await expect(live.liveFrame({ type: 'embed_assistant_project_commit', payload: {} }, signal)).rejects.toMatchObject({ code: 'core_busy' });
		await expect(live.liveClose({ itemId: 'item' }, signal)).rejects.toMatchObject({ code: 'core_busy' });
		expect(timeouts).toEqual([FRAME_BORROW_TIMEOUT_MS, 5000]);
		expect(FRAME_BORROW_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
	});
});
