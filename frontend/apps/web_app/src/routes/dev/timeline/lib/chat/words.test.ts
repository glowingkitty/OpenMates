// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { picturesOf, shownWords, withoutPictures } from './words';

const block = (type: string, id: string): string => '```json\n' + JSON.stringify({ type, embed_id: id }) + '\n```';
const here = { isHere: () => true };

describe('pictures of a message', () => {
	const sent = `${block('image', 'a')}\n\nWhat is on these?\n\n${block('image', 'b')}\n\n${block('pdf', 'c')}`;
	it('are found in their order, other files are not', () => expect(picturesOf(sent)).toEqual(['a', 'b']));
	it('leave the words and the other files', () =>
		expect(withoutPictures(sent)).toBe(`What is on these?\n\n${block('pdf', 'c')}`));
	it('are taken out of an answer too', () => expect(shownWords(sent, here)).not.toContain('"image"'));
	it('a message of words stays as it is', () => {
		expect(picturesOf('Hello')).toEqual([]);
		expect(withoutPictures('Hello')).toBe('Hello');
	});
});

describe('shownWords', () => {
	it('leaves out the result of a skill and the gap it stood in', () => {
		expect(shownWords(`${block('app_skill_use', 'a')}\n\nThree places are open.\n\n${block('app_skill_use', 'b')}\n\nBook early.`, here)).toBe(
			'Three places are open.\n\nBook early.'
		);
	});
	it('leaves out large previews, also the list points that held only one', () => {
		expect(shownWords('Two trains:\n\n- [!](embed:one-k8D)\n- [!](embed:two-p2A)\n\nThe first is faster.', here)).toBe(
			'Two trains:\n\nThe first is faster.'
		);
	});
	it('keeps the words around a preview in the same line', () => {
		expect(shownWords('See this: [!](embed:one-k8D)', here)).toBe('See this:');
	});
	it('keeps what the assistant wrote itself', () => {
		const words = `Here it is.\n\n${block('code', 'c')}`;
		expect(shownWords(words, here)).toBe(words);
	});
	it('keeps JSON that is no embed', () => {
		const words = 'The setting:\n\n```json\n{"type": "module"}\n```';
		expect(shownWords(words, here)).toBe(words);
	});
	it('does not repeat the embed shown as the picture', () => {
		expect(shownWords(`${block('image', 'p')}\n\nThe bridge.`, { ...here, pictured: 'p' })).toBe('The bridge.');
	});
	it('keeps a link only while its result is here', () => {
		const words = 'Try [Café Luna](embed:luna-k8D) or [the pier](embed:pier-p2A).';
		expect(shownWords(words, { isHere: (ref) => ref === 'luna-k8D' })).toBe('Try [Café Luna](embed:luna-k8D) or the pier.');
	});
	it('shows nothing of a skill block that is still being written', () => {
		expect(shownWords('One moment.\n\n```json\n{"type": "app_skill_use", "emb', here)).toBe('One moment.');
	});
	it('is empty when the answer held only results', () => {
		expect(shownWords(block('app_skill_use', 'a'), here)).toBe('');
	});
});
