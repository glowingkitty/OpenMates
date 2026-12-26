// contract-test-file: tooling
/** A card without a picture made for it begins the answer in a bubble; a table and code are drawn. Never a title, never a list. */
import { describe, expect, it } from 'vitest';
import { EVERYDAY_ANSWERS } from '../../../../../../../tests/timeline/helpers/everyday-answers';
import { cardAnswer, saidBy } from './cardAnswer';
import { plain } from './blocks';

const TABLE = '| Day | Price |\n|---|---|\n| Monday | 12 € |\n| Tuesday | 14 € |';
const big = (...answers: string[]) => cardAnswer(answers, 't')?.heading;
const everyday = (name: string) => cardAnswer([EVERYDAY_ANSWERS.find((answer) => answer.name === name)!.markdown], 't')!;
const letters = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

describe('Which three herbs grow well on a sunny balcony?', () => {
	const LIST = '1. **Rosemary** loves full sun.\n2. **Thyme** stays small.\n3. **Sage** wants a deep pot.';
	it('begins the answer and never shows its list on paper', () => {
		expect(cardAnswer([`Three herbs do well in full sun. Here they are:\n\n${LIST}`], 't')).toEqual({ layout: 'answer', heading: 'Three herbs do well in full sun', tint: 't' });
		expect(big(`These grow well:\n\n${LIST}`)).toBe('These grow well: Rosemary loves full sun, Thyme stays small, Sage wants a deep pot');
		expect(big('- Rosemary\n- Thyme'), 'without a lead').toBe('Rosemary, Thyme');
		expect(big('### 1. Rosemary\nIt loves full sun.\n\n### 2. Thyme\nIt stays small.')).toBe('It loves full sun');
		expect(everyday('Tip for dinner').layout, 'nor its figure').toBe('answer');
	});
	it('leaves out the title an answer gives itself, also above a table and code', () => {
		expect(big(`## Prices of the week\n\n${TABLE}`)).toBeUndefined();
		expect(everyday('Meeting notes').heading).toBe('We start on 3 March with two videos');
	});
	it.each(EVERYDAY_ANSWERS.map((answer) => [answer.name, answer.markdown] as const))('%s: words of the answer, a table or code', (_, markdown) => {
		const picture = cardAnswer([markdown], 't')!;
		expect(['answer', 'table', 'code']).toContain(picture.layout);
		if (picture.layout !== 'answer') return;
		const source = ` ${letters(plain(markdown.replace(/^\s*\d+\.\s|\[[ x]\]/gm, '').replace(/\n/g, ' ').replace(/[|#]/g, ' ')))} `;
		expect(source).toContain(letters(picture.heading!.replace(/…$/, '')));
		expect(picture.heading).not.toMatch(/\*\*|\]\(/);
	});
	it('says how many more rows a table has', () => {
		const rows = Array.from({ length: 12 }, (_, i) => `| Item ${i} | ${i} € |`).join('\n');
		expect(cardAnswer([`| Name | Cost |\n|---|---|\n${rows}`], 't')?.total).toBe(12);
	});
	it('shows the words of links and stress, never their signs', () => {
		expect(big('**[Basil](wiki:Basil)** likes a warm place.')).toBe('Basil likes a warm place');
		expect(big('"Most of the plan is done. The rest follows in May."'), 'a quote that goes on').toBe('Most of the plan is done');
		expect(big('"Most of the plan is done."')).toBe('"Most of the plan is done."');
	});
});

describe('How much water does one cup of rice need?', () => {
	it.each([
		['typed', 'Use two cups of water for one cup of white rice.', 'Use two cups of water for one cup of white rice'],
		['called: the question said again', 'You want to know how much water you need to cook one cup of white rice on the stove. Use two cups of water.', 'Use two cups of water'],
		['called: a greeting before it', 'Sure! You want to know how much water one cup of rice needs. Use two cups of water. Let it rest afterwards.', 'Use two cups of water'],
		['a lead with the answer behind it', 'Here is the short answer: use two cups of water.', 'Use two cups of water'],
		['a lead without it', 'Sure, here is how much water you need. Two cups of water are right.', 'Two cups of water are right'],
		['praise', "That's a great question. Two cups of water are right.", 'Two cups of water are right'],
		['a title of its own', '# Rice water ratio\n\n## Amount\nTwo cups of water are right.', 'Two cups of water are right'],
		['a sentence that refers back', 'It needs two cups of water.', 'It needs two cups of water'],
		['German', 'Gerne! Du möchtest wissen, wie viel Wasser eine Tasse Reis braucht. Nimm zwei Tassen Wasser.', 'Nimm zwei Tassen Wasser']
	])('says the sentence that answers it (%s)', (_, answer, expected) => {
		expect(cardAnswer([answer], 't')).toEqual({ layout: 'answer', heading: expected, tint: 't' });
	});
	it('says the whole of a long first sentence and leaves the end to the card', () => {
		const long = 'Use two cups of water for one cup of white rice, a little more for brown rice, and let the pot stand covered for ten minutes after the water has gone, so that the grains stay loose';
		expect(big(`${long}. Then stir it.`)).toBe(long);
	});
	it('takes the answer before a thank-you', () => {
		expect(big('You are welcome!', 'Use two cups of water.')).toBe('Use two cups of water');
	});
});

describe('the answers of a chat', () => {
	it('draws a table and code as they are', () => {
		expect(cardAnswer([TABLE], 't')).toMatchObject({ layout: 'table' });
		expect(everyday('Remove duplicates').layout).toBe('code');
	});
	it('stays what an earlier answer gave when only a thank-you follows', () => {
		expect(cardAnswer(['You are welcome, have a good trip.', TABLE], 't')).toEqual(cardAnswer([TABLE], 't'));
	});
	it('begins an answer that says nothing too, when there is no other', () => {
		for (const [said, begins] of [['You are welcome, have a good trip.', 'You are welcome, have a good trip'], ['Let me look that up for you.', 'Let me look that up for you']]) {
			expect(saidBy(said, 't'), said).toBeUndefined();
			expect(big(said)).toBe(begins);
		}
		expect(cardAnswer([], 't')).toBeUndefined();
	});
});
