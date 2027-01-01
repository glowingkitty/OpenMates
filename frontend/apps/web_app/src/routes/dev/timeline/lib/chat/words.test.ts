// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { askedWords, expectedAbove, expectedDrawn, linkedRefs, namesEmbed, picturesOf, shownWords, withoutPictures, writtenEmbeds } from './words';

const block = (type: string, id: string): string => '```json\n' + JSON.stringify({ type, embed_id: id }) + '\n```';
const here = { isHere: () => true };

describe('namesEmbed', () => {
	it('knows a result, a picture and a page, but not JSON the answer is about', () => {
		for (const type of ['app_skill_use', 'image', 'code']) expect(namesEmbed(`One moment.\n\n${block(type, 'a')}`), type).toBe(true);
		expect(namesEmbed('The setting:\n\n```json\n{"type": "module"}\n```')).toBe(false);
		expect(namesEmbed('Only words.')).toBe(false);
	});
});

describe('linkedRefs', () => {
	it('names each linked result once and leaves pages and pictures out', () => {
		const answer = `See [one](embed:source-1), [again](embed:source-1), [two](embed:my%20source) and [a page](https://example.org).\n\n${block('image', 'a')}`;
		expect(linkedRefs(answer)).toEqual(['source-1', 'my source']);
		expect(linkedRefs('Only words.')).toEqual([]);
	});
});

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

describe('a question about a result', () => {
	const asked = '```json\n' + JSON.stringify({ type: 'website', embed_id: 'w', reference_only: true }) + '\n```';
	it('shows only its words', () => {
		expect(askedWords(`Is it open late?\n\n${asked}`)).toBe('Is it open late?');
		expect(askedWords(`${block('image', 'i')}\n\nIs it open late?\n\n${asked}`)).toBe('Is it open late?');
	});
	it('keeps the result when there are no words', () => expect(askedWords(asked)).toBe(asked));
	it('keeps what was sent along itself', () =>
		expect(askedWords(`Read this\n\n${block('pdf', 'c')}`)).toBe(`Read this\n\n${block('pdf', 'c')}`));
});

describe('the note on advice below an answer', () => {
	const note = '*⚠️ This is educational information only.*';
	it('does not make a heading of the last paragraph', () =>
		expect(shownWords(`Stretch slowly.\n---\n${note}`, here)).toBe(`Stretch slowly.\n\n---\n${note}`));
	it('not while it is being written either', () => {
		expect(shownWords('Stretch slowly.\n---', here)).toBe('Stretch slowly.\n\n---');
		expect(shownWords('Stretch slowly.\n---\n', here)).toBe('Stretch slowly.\n\n---');
	});
	it('leaves a heading that is written this way alone', () =>
		expect(shownWords('Stretches\n---\nTurn your head.', here)).toBe('Stretches\n---\nTurn your head.'));
});

describe('what stands above an answer', () => {
	const image = block('image', 'i');
	const page = block('code', 'p');
	it('is the one written later of its image and its page', () => {
		expect(expectedAbove(`${image}\n\n${page}`, 'p')).toBe('p');
		expect(expectedAbove(`${page}\n\n${image}`, 'p')).toBe('i');
	});
	it('is the last image, or the page, when there is only one kind', () => {
		expect(expectedAbove(`${block('image', 'h')}\n\n${image}`, undefined)).toBe('i');
		expect(expectedAbove(page, 'p')).toBe('p');
		expect(expectedAbove('Hello', undefined)).toBeUndefined();
	});
});

describe('previews the assistant wrote', () => {
	const words = `${block('app_skill_use', 'a')}\n\n${block('image', 'i')}\n\nHere.\n\n${block('code', 'c')}\n\n${block('code', 'c')}`;
	it('are found once, without results of skills and pictures', () => expect(writtenEmbeds(words)).toEqual(['c']));
	it('stay out of the words until it is known what they are', () =>
		expect(shownWords(words, { ...here, waits: (id) => id === 'c' })).toBe('Here.'));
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

describe('a result that will be the picture of its answer', () => {
	const kinds = ['mail', 'docs-doc', 'sheet', 'code', 'calendar-event', 'recipe', 'mindmap', 'event'];
	const drawn = (): string => 'drawn';
	it('is the one named last, whatever its kind, and leaves the words', () => {
		for (const type of kinds) {
			const said = `Here it is.\n\n${block(type, 'first')}\n\n${block(type, 'last')}`;
			const expected = expectedDrawn(said, 'last', drawn);
			expect(expected, type).toBe('last');
			const words = shownWords(said, { ...here, waits: (id) => id === expected });
			expect(words, `${type}: the other one stays`).toContain('"first"');
			expect(words, type).not.toContain('"last"');
		}
	});
	it('is none when the picture is something else or cannot be drawn', () => {
		const mail = block('mail', 'm');
		expect(expectedDrawn(mail, 'm', () => 'plain')).toBeUndefined();
		expect(expectedDrawn(mail, undefined, drawn)).toBeUndefined();
		expect(expectedDrawn(`${mail}\n\n${block('app_skill_use', 's')}`, 's', drawn), 'the result of a skill came later').toBeUndefined();
		expect(expectedDrawn(`${block('image', 'i')}\n\n${mail}`, 'm', drawn), 'an image wins').toBeUndefined();
		expect(expectedDrawn(`${block('code', 'p')}\n\n${mail}`, 'm', (id) => (id === 'p' ? 'visual' : 'drawn')), 'a page wins').toBeUndefined();
	});
});
