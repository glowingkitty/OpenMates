// contract-test-file: tooling
/** The big words of a card are the answer: its points, else its first sentence that says something, never a title. */
import { describe, expect, it } from 'vitest';
import { EVERYDAY_ANSWERS } from '../../../../../../../tests/timeline/helpers/everyday-answers';
import { cardAnswer, MOST_POINTS } from './cardAnswer';
import { plain } from './blocks';

const TABLE = '| Day | Price |\n|---|---|\n| Monday | 12 € |\n| Tuesday | 14 € |';
const points = (...answers: string[]) => cardAnswer(answers, 't')?.rows?.map((row) => row.cells.join(' | '));
const big = (...answers: string[]) => cardAnswer(answers, 't')?.heading;
const everyday = (name: string) => cardAnswer([EVERYDAY_ANSWERS.find((answer) => answer.name === name)!.markdown], 't')!;
const letters = (text: string) => text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

describe('Which three herbs grow well on a sunny balcony?', () => {
	const HERBS = ['Rosemary', 'Thyme', 'Sage'];
	it.each([
		['a numbered list with explanations', '1. **Rosemary** (Salvia rosmarinus): It loves full sun and needs little water.\n2. **Thyme (Thymus vulgaris):** Very robust, and bees like it.\n3. **Sage**: Give it a large pot with sandy soil.'],
		['a list whose names open a sentence', '- **Rosemary** loves full sun and copes with dry soil.\n- **Thyme** stays small and forgives a forgotten watering.\n- **Sage** wants a deep pot and good drainage below it.'],
		['headings', '### 1. Rosemary\nIt loves full sun.\n\n### 2. Thyme\nIt stays small.\n\n### 3. Sage\nIt wants a deep pot.'],
		['paragraphs', '**Rosemary** loves full sun and copes with dry soil for days.\n\n**Thyme** stays small and forgives a forgotten watering now and then.\n\n**Sage** wants a deep pot.'],
		['one sentence', 'For a sunny balcony I would take **Rosemary**, **Thyme** and **Sage**, because all of them come from dry places.']
	])('shows the three herbs of %s', (_, answer) => {
		const picture = cardAnswer([`Great question! These three do well in full sun:\n\n${answer}\n\nIf you like, I can suggest pots.`], 't')!;
		expect(picture.rows?.map((row) => row.cells[0])).toEqual(HERBS);
		expect(picture).toMatchObject({ titled: true });
		expect(picture.heading, 'no title stands above them').toBeUndefined();
	});
});

describe('how many more there are', () => {
	const table = (rows: number) => `| Name | Cost |\n|---|---|\n${Array.from({ length: rows }, (_, i) => `| Item ${i} | ${i} € |`).join('\n')}`;
	it('is the real number of rows and steps', () => {
		expect(cardAnswer([table(12)], 't')?.total).toBe(12);
		expect(cardAnswer([table(5)], 't')?.total).toBeUndefined();
		expect(cardAnswer(['1. Open it\n2. Wait\n3. Close it\n4. Go home\n5. Rest'], 't')).toMatchObject({ layout: 'steps', total: 5 });
		expect(cardAnswer(['### 1. Rosemary\nSun.\n\n### 2. Thyme\nSmall.\n\n### 3. Sage\nDeep.\n\n### 4. Mint\nWet.'], 't')?.total).toBe(4);
		expect(cardAnswer(['1. Open it\n2. Wait\n3. Close it'], 't')?.total).toBeUndefined();
		expect(cardAnswer(['- Red apples\n- Ripe plums\n- Pears\n- Figs'], 't')?.total, 'only steps are counted').toBeUndefined();
	});
});

describe('points stand alone', () => {
	it('shows the words of links, stress and notes, never their signs', () => {
		expect(points('- **[Basil](wiki:Basil)**\n- *The Little Book\n- Chives[1]')).toEqual(['Basil', 'The Little Book', 'Chives']);
		expect(big('"Most of the plan is done. The rest follows in May."'), 'a quote that goes on').toBe('Most of the plan is done');
		expect(big('"Most of the plan is done."')).toBe('"Most of the plan is done."');
	});
	it('never shows parts of sentences', () => {
		const answer =
			'**From a botanical perspective**, thyme is a small shrub that stores its oils in the leaves, which is why it smells even when it is dry.\n\n' +
			'**If you** water it too often, the roots start to rot and the plant loses its leaves within a few weeks, also in summer.';
		const picture = cardAnswer([answer], 't')!;
		expect(picture.rows, 'bold words that open a sentence are no points').toBeUndefined();
		expect(picture.heading).toMatch(/^From a botanical perspective, thyme is a small shrub .* even when it is dry$/);
	});
	it('has fewer points when others would have to be cut', () => {
		const long = 'A very long point without any clause that just keeps going on and on for ever and never ends';
		expect(points(`- Red apples\n- ${long}\n- Ripe plums`)).toEqual(['Red apples', 'Ripe plums']);
		expect(points('1. Open it\n2. Plug it back in and wait for the green light\n3. Close it'), 'a card with room for it shows it whole').toEqual(['Open it', 'Plug it back in and wait for the green light', 'Close it']);
		expect(points(`1. Open it\n2. ${long}\n3. Close it`), 'no step is left out in between').toEqual(['Open it']);
	});
	it('shows a short fact beside every name or beside none', () => {
		expect(points('- **Oak**: warm\n- **Stone**: cool')).toEqual(['Oak | warm', 'Stone | cool']);
		expect(points('- **Oak**: warm\n- **Stone**: cool, with grey or brown veins')).toEqual(['Oak', 'Stone']);
	});
	it('leaves out the title an answer gives itself, also above a table and code', () => {
		expect(everyday('Pancakes').heading).toBeUndefined();
		expect(everyday('Reset the router').heading).toBeUndefined();
		expect(big(`## Prices of the week\n\n${TABLE}`)).toBeUndefined();
		expect(everyday('Meeting notes').heading).toBe('We start on 3 March with two videos');
	});
	it.each(EVERYDAY_ANSWERS.map((answer) => [answer.name, answer.markdown] as const))('%s: whole words of the answer without dots', (_, markdown) => {
		const picture = cardAnswer([markdown], 't')!;
		if (!picture.titled) return;
		const source = ` ${letters(plain(markdown.replace(/\n/g, ' ').replace(/[|#]/g, ' ')))} `;
		expect(picture.rows?.length ?? 0).toBeLessThanOrEqual(MOST_POINTS);
		expect(!!picture.heading, 'a sentence or points, never both').toBe(!picture.rows);
		for (const text of [picture.heading ?? '', ...(picture.rows ?? []).flatMap((row) => row.cells)]) {
			expect(source).toContain(` ${letters(text)} `.replace(/^ +$/, ' '));
			expect(text).not.toMatch(/…|\*\*|\]\(/);
		}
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
	it('draws a table, code and a figure as they are', () => {
		expect(cardAnswer([TABLE], 't')).toMatchObject({ layout: 'table' });
		expect(everyday('Remove duplicates').layout).toBe('code');
		expect(everyday('Tip for dinner')).toMatchObject({ layout: 'number', figure: '12.60 €' });
	});
	it('stays the table an earlier answer gave when only words follow', () => {
		expect(cardAnswer(['You are welcome, have a good trip.', TABLE], 't')).toEqual(cardAnswer([TABLE], 't'));
	});
	it('is nothing without an answer that says something, so the question stays', () => {
		for (const said of ['Berlin weather: ', 'You are welcome, have a good trip.', 'You want to know why the sky is blue.', 'Sure, here is how much water you need.', 'Let me look that up for you.'])
			expect(cardAnswer([said], 't'), said).toBeUndefined();
		expect(cardAnswer([], 't')).toBeUndefined();
	});
});
