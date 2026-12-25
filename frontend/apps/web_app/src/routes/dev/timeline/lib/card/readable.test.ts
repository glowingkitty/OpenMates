// contract-test-file: tooling
/** A pressed result is waited for while it cannot be read yet, and only as long as the press counts. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmbedData } from '@openmates/ui/src/services/embedResolver';
import { whenReadable } from './readable';

const mail: EmbedData = { embed_id: 'a', type: 'mail', status: 'finished', content: 'x', createdAt: 1, updatedAt: 1 };

describe('whenReadable', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it('gives at once what can be read', async () => {
		const now = vi.fn(async () => mail);
		const last = vi.fn(async () => null);
		expect(await whenReadable('a', { now, last }, () => true)).toBe(mail);
		expect(now).toHaveBeenCalledTimes(1);
		expect(last).not.toHaveBeenCalled();
	});

	it('waits for a key that arrives a moment later', async () => {
		let there = false;
		setTimeout(() => (there = true), 900);
		const last = vi.fn(async () => null);
		const found = whenReadable('a', { now: async () => (there ? mail : null), last }, () => true);
		await vi.advanceTimersByTimeAsync(1200);
		expect(await found).toBe(mail);
		expect(last).not.toHaveBeenCalled();
	});

	it('waits for the server at the end, and then says that it is not there', async () => {
		const now = async (): Promise<null> => null;
		const got = whenReadable('a', { now, last: async () => mail }, () => true);
		await vi.advanceTimersByTimeAsync(6000);
		expect(await got).toBe(mail);
		const none = whenReadable('a', { now, last: async () => null }, () => true);
		await vi.advanceTimersByTimeAsync(6000);
		expect(await none).toBeNull();
	});

	it('opens nothing after the person has left or pressed something else', async () => {
		let counts = true;
		const last = vi.fn(async () => mail);
		const found = whenReadable('a', { now: async () => (counts ? null : mail), last }, () => counts);
		await vi.advanceTimersByTimeAsync(300);
		counts = false;
		await vi.advanceTimersByTimeAsync(6000);
		expect(await found).toBeNull();
		expect(last).not.toHaveBeenCalled();
	});
});
