// contract-test-file: tooling
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ownMessages = vi.hoisted(() => vi.fn());
vi.mock('./chatContent', () => ({ ownMessages }));
vi.mock('../card/result', () => ({ wordsOf: (text: string) => text.replace(/\[embed\]/g, '').trim() }));

import { firstMessage } from './firstMessage';

describe('the first message on a card', () => {
	beforeEach(() => ownMessages.mockReset());

	it('is not cut like a title', async () => {
		const words = 'Which plants grow well on a shady balcony that gets a lot of wind in winter and hardly any rain?';
		ownMessages.mockResolvedValue({ messages: [words, 'And in summer?'], whole: true });
		expect(await firstMessage('chat')).toBe(words);
	});

	it('is the first message that has words', async () => {
		ownMessages.mockResolvedValue({ messages: ['[embed]', 'What is this?'], whole: true });
		expect(await firstMessage('chat')).toBe('What is this?');
	});

	it('is never a later message while the beginning of the chat is not here', async () => {
		ownMessages.mockResolvedValue({ messages: ['And in summer?'], whole: false });
		expect(await firstMessage('chat')).toBe('');
	});

	it('is short enough for a card, and reads only what this device holds', async () => {
		ownMessages.mockResolvedValue({ messages: ['a'.repeat(1000)], whole: true });
		expect(await firstMessage('chat')).toHaveLength(400);
		expect(ownMessages).toHaveBeenCalledWith('chat');
	});
});
