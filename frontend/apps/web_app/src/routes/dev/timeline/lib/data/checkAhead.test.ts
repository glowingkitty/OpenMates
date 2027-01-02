// contract-test-file: tooling
/** The early check starts only where a picture may be made, and only with words of this chat. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	ahead: vi.fn(async () => undefined),
	on: vi.fn(() => true),
	made: vi.fn(async () => true),
	may: vi.fn(async () => true),
	latest: vi.fn(),
	forget: (): void => undefined
}));
vi.mock('@openmates/ui/src/components/enter_message/services/webPIIDetectionService', () => ({ checkWindowsAhead: h.ahead }));
vi.mock('svelte-i18n', async () => ({ locale: (await import('svelte/store')).readable('de-DE') }));
vi.mock('../card/result', () => ({ wordsOf: (text: string) => text.trim() }));
vi.mock('./accountScope', () => ({ onAccountChange: (forget: () => void) => void (h.forget = forget) }));
vi.mock('./answerText', () => ({ answerText: async (_: string, message: { content: string }) => message.content }));
vi.mock('./askCard', () => ({ cardsSwitchedOn: h.on, cardsAreMade: h.made }));
vi.mock('./chatContent', () => ({ latestMessages: h.latest }));
vi.mock('./newAnswerPicture', () => ({ mayAsk: h.may }));

import type { AIMessageUpdatePayload } from '@openmates/ui/src/types/chat';
import { checkAhead } from './checkAhead';

const piece = (text: string, over: Partial<AIMessageUpdatePayload> = {}): AIMessageUpdatePayload =>
	({ chat_id: 'chat', message_id: 'answer', full_content_so_far: text, is_final_chunk: false, ...over }) as AIMessageUpdatePayload;

beforeEach(() => {
	vi.clearAllMocks();
	h.forget();
	h.latest.mockResolvedValue({
		messages: [
			{ role: 'user', content: 'How much water?', streaming: false, id: 'question' },
			{ role: 'assistant', content: 'Two', streaming: true, id: 'answer' }
		]
	});
});
afterEach(() => vi.restoreAllMocks());

describe('the early check', () => {
	it('looks through the question and the answer so far, and reads the chat once per answer', async () => {
		await checkAhead(piece('Two cups'));
		await checkAhead(piece('Two cups of water '));
		expect(h.ahead.mock.calls).toEqual([
			[['How much water?'], 'Two cups'],
			[['How much water?'], 'Two cups of water']
		]);
		expect(h.made).toHaveBeenCalledExactlyOnceWith({ chatId: 'chat', answerId: 'answer', language: 'de' });
		expect(h.latest).toHaveBeenCalledTimes(1);
	});
	it.each([
		['cards are switched off', () => h.on.mockReturnValueOnce(false)],
		['the chat is shared', () => h.may.mockResolvedValueOnce(false)],
		['the account gets no pictures', () => h.made.mockResolvedValueOnce(false)]
	])('does nothing when %s', async (_, arrange) => {
		arrange();
		await checkAhead(piece('Two cups'));
		expect(h.ahead).not.toHaveBeenCalled();
	});
	it('stops for an account that is gone, and a failure names no words', async () => {
		h.latest.mockImplementationOnce(async () => {
			h.forget();
			return { messages: [] };
		});
		await checkAhead(piece('Two cups'));
		expect(h.ahead).not.toHaveBeenCalled();
		const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		h.ahead.mockRejectedValueOnce(new Error('Two cups'));
		await checkAhead(piece('Two cups'));
		expect(JSON.stringify(warned.mock.calls)).not.toContain('Two cups');
	});
});
