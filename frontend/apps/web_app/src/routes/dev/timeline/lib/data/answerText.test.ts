// contract-test-file: tooling
/** The text that is sent for a card holds the tables of an answer; the answers are made up. */
import { expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ asked: [] as unknown[] }));

vi.mock('@openmates/ui/src/services/embedResolver', () => ({
	resolveEmbed: async (id: string, how: unknown) => {
		h.asked.push(how);
		return id;
	}
}));
vi.mock('../card/result', () => ({
	wordsOf: (text: string) => text.replace(/\[\w+\]/g, '').trim(),
	embedIdsOf: ({ content }: { content: string }) => [...content.matchAll(/\[(\w+)\]/g)].map((m) => m[1]).reverse(),
	openEmbed: async (id: string, read: (id: string) => Promise<unknown>) => (await read(id)) && { key: id === 'page' ? 'web-website' : 'sheets-sheet', content: { id } }
}));
vi.mock('../pictures/results/resultPicture', () => ({
	sheetOf: ({ id }: { id: string }) => ({
		title: id === 'long' ? 'Long' : 'Rice',
		headers: ['Kind', 'Water'],
		rows: id === 'long' ? Array.from({ length: 500 }, (_, i) => [`Kind ${i}`, 'x'.repeat(200)]) : [['Basmati', '1½ cups']]
	})
}));

import { answerText } from './answerText';

it('puts the tables of an answer behind its words, read from this device alone', async () => {
	expect(await answerText('chat', { role: 'assistant', content: 'It depends on the kind.[page][rice]' })).toBe('It depends on the kind.\n\nRice\nKind | Water\nBasmati | 1½ cups');
	expect(h.asked).toEqual([{ chatId: 'chat', localOnly: true }, { chatId: 'chat', localOnly: true }]);
});

it('sends the first rows of a long table, whole ones only', async () => {
	const text = await answerText('chat', { role: 'assistant', content: '[long]' });
	expect(text.length).toBeLessThan(4100);
	expect(text.split('\n').at(-1)).toMatch(/^Kind \d+ \| x{200}$/);
});

it('leaves the words of the person as they are', async () => {
	expect(await answerText('chat', { role: 'user', content: 'How much water?[rice]' })).toBe('How much water?');
});
