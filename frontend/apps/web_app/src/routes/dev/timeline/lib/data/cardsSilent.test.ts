// contract-test-file: tooling
import { describe, expect, it, vi } from 'vitest';
import { isSilent } from './cardsSilent';

const call = { chat_id: 'c', messages_v: 0, encrypted_title: null, encrypted_draft_md: null };

describe('isSilent', () => {
	it('is true for a call without a word', async () => {
		expect(await isSilent(call, async () => [])).toBe(true);
	});

	it('is false as soon as a first message is stored here, confirmed or not', async () => {
		expect(await isSilent(call, async () => [{ status: 'sending' }])).toBe(false);
		expect(await isSilent({ ...call, messages_v: 1 }, async () => [])).toBe(false);
	});

	it('is false for a chat with a name or a draft', async () => {
		expect(await isSilent({ ...call, encrypted_title: 'x' }, async () => [])).toBe(false);
		expect(await isSilent({ ...call, encrypted_draft_md: 'x' }, async () => [])).toBe(false);
	});

	it('is false when the messages could not be read', async () => {
		const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await isSilent(call, () => Promise.reject(new Error('locked')))).toBe(false);
		expect(log).toHaveBeenCalledOnce();
		log.mockRestore();
	});
});
