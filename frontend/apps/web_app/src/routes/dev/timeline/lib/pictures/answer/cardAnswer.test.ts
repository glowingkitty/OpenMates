// contract-test-file: tooling
/** A card without a picture made for it shows what the device can draw (number, steps, yes or no, table, code), else the beginning of the answer in a bubble. Never a title, never a list. */
import { describe, expect, it } from 'vitest';
import { EVERYDAY_ANSWERS } from '../../../../../../../tests/timeline/helpers/everyday-answers';
import { beginning, cardAnswer, saidBy } from './cardAnswer';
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
	});
	it('leaves out the title an answer gives itself, also above a table and code', () => {
		expect(big(`## Prices of the week\n\n${TABLE}`)).toBeUndefined();
		expect(everyday('Meeting notes').heading).toBe('We start on 3 March with two videos');
	});
	it.each(EVERYDAY_ANSWERS.map((answer) => [answer.name, answer.markdown] as const))('%s: what the device can draw, else words of the answer', (_, markdown) => {
		const picture = cardAnswer([markdown], 't')!;
		expect(['answer', 'table', 'code', 'number', 'steps', 'results']).toContain(picture.layout);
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

describe('what the device draws by itself comes before the message', () => {
	const steps = (...answers: string[]) => {
		const picture = cardAnswer(answers, 't');
		return picture?.layout === 'steps' ? picture.rows?.map((row) => row.cells.join(' | ')) : undefined;
	};
	it('one number stands large', () => {
		expect(cardAnswer(['The Moon is about 384,400 km away from Earth.'], 't')).toMatchObject({ layout: 'number', figure: '384,400 km' });
		expect(everyday('Distance to the Moon')).toMatchObject({ layout: 'number', figure: '384,400 km' });
		expect(everyday('Tip for dinner')).toMatchObject({ layout: 'number', figure: '12.60 €' });
	});
	it('what to do stands there as numbered steps, and how many more there are', () => {
		const pasta = 'Here is how:\n\n1. Boil 200 g pasta\n2. Fry 250 g mushrooms until golden\n3. Add garlic and cream\n4. Mix it all and serve';
		expect(steps(pasta)).toEqual(['Boil 200 g pasta', 'Fry 250 g mushrooms until golden', 'Add garlic and cream']);
		expect(cardAnswer([pasta], 't')).toMatchObject({ titled: true, total: 4 });
		expect(cardAnswer([pasta], 't')?.heading, 'no title stands above them').toBeUndefined();
		expect(steps('1. **Unplug the power cable**: It is the black one at the back.\n2. **Wait for half a minute**: Then all lights are off.')).toEqual(['Unplug the power cable', 'Wait for half a minute']);
		expect(steps('### Step 1: Unplug it\nThe black cable.\n\n### Step 2: Wait\nHalf a minute.')).toEqual(['Step 1 | Unplug it', 'Step 2 | Wait']);
		expect(everyday('Reset the router').layout).toBe('steps');
		expect(steps(`## Ingredients\n- 200 g pasta\n- 250 g mushrooms\n- Cream\n\n## Method\n${pasta}`), 'not the list of what is needed').toHaveLength(3);
	});
	it('no step is cut or left out in between', () => {
		const long = 'Keep going without any pause and on and on for ever and never ending because there is so much to be told here about it';
		expect(steps(`1. Open the back door\n2. Pull out the plug\n3. ${long}\n4. Close the back door`)).toEqual(['Open the back door', 'Pull out the plug']);
		expect(cardAnswer([`1. Open the back door\n2. ${long}\n3. Close the back door`], 't')?.layout, 'one alone is not the way').toBe('answer');
	});
	it('names are no steps, also when they are numbered', () => {
		for (const names of ['1. Rosemary\n2. Thyme\n3. Sage', '1. **Rosemary**: It loves full sun.\n2. **Lemon balm (Melissa)**: It wants some shade.']) expect(cardAnswer([names], 't')?.layout, names).toBe('answer');
	});
	it('a yes or no stands large with all of its reason, or not at all', () => {
		expect(cardAnswer(['Yes, you can freeze fresh bread.'], 't')).toEqual({ layout: 'results', info: { template: 'yesno', answer: 'Yes', reason: 'You can freeze fresh bread' }, tint: 't' });
		expect(cardAnswer(['Nein. Der Laden hat sonntags zu.'], 't')?.info).toMatchObject({ answer: 'Nein', reason: 'Der Laden hat sonntags zu' });
		expect(everyday('Short yes').layout, 'its "but" has no room').toBe('answer');
		expect(cardAnswer(['No trains run on Sunday.'], 't')?.layout).toBe('answer');
	});
	it('the thing an answer made is not a number in it', () => {
		expect(beginning('It counts 25 minutes.', 't')).toEqual({ layout: 'answer', heading: 'It counts 25 minutes', tint: 't' });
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
