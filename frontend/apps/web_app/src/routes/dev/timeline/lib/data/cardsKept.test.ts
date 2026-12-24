// contract-test-file: tooling
/** After a sync event only changed or incomplete cards are read again. */
import { describe, expect, it } from 'vitest';
import type { Chat } from '@openmates/ui/src/types/chat';
import { inSteps, stillGood, type Look } from './cardsKept';

const chat = (over: object = {}): Chat =>
	({ chat_id: 'c', encrypted_title: 'x', encrypted_icon: 'i', messages_v: 2, updated_at: 5, ...over }) as unknown as Chat;
const look = (over: Partial<Look> = {}): Look => ({ chat: chat(), title: 'Kitchen', icon: 'sofa', ...over });

describe('stillGood', () => {
	// contract-test: tooling
	it('keeps a complete card of an unchanged chat', () => {
		expect(stillGood(look(), chat())).toBe(true);
		expect(stillGood(look(), chat({ encrypted_category: null }))).toBe(true);
	});

	// contract-test: tooling
	it('reads again what changed, what was missing and what waits for an answer', () => {
		expect(stillGood(undefined, chat())).toBe(false);
		for (const change of [{ messages_v: 3 }, { updated_at: 6 }, { encrypted_title: 'y' }, { encrypted_card_meta: 'm' }]) {
			expect(stillGood(look(), chat(change))).toBe(false);
		}
		expect(stillGood(look({ title: null }), chat())).toBe(false);
		expect(stillGood(look({ icon: undefined }), chat())).toBe(false);
		const question = { heading: 'Which one?', text: '', choices: [] };
		expect(stillGood(look({ details: { v: 1, updatedAt: 1, question } as Look['details'] }), chat())).toBe(false);
	});
});

describe('inSteps', () => {
	// contract-test: tooling
	it('keeps the order and never does more than one step at a time', async () => {
		let running = 0;
		let most = 0;
		const result = await inSteps([1, 2, 3, 4, 5], 2, async (n) => {
			most = Math.max(most, (running += 1));
			await Promise.resolve();
			running -= 1;
			return n * 2;
		});
		expect(result).toEqual([2, 4, 6, 8, 10]);
		expect(most).toBe(2);
	});
});
