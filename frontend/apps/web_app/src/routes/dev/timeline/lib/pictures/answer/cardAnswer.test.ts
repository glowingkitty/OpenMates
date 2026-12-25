// contract-test-file: tooling
/** A card shows a short title and whole points of its answer, never the cut beginning of its text. */
import { describe, expect, it } from 'vitest';
import { EVERYDAY_ANSWERS } from '../../../../../../../tests/timeline/helpers/everyday-answers';
import { cardAnswer, MOST_POINTS } from './cardAnswer';
import { plain } from './blocks';

const TABLE = '| Day | Price |\n|---|---|\n| Monday | 12 € |\n| Tuesday | 14 € |';
const points = (...answers: string[]) => cardAnswer(answers, 't')?.rows?.map((row) => row.cells.join(' | '));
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
		expect(picture.heading, 'the title is the one of the chat').toBeUndefined();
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
		expect(points('"Most of the plan is done. The rest follows in May."')?.[0], 'a quote that goes on').toBe('Most of the plan is done');
		expect(points('"Most of the plan is done."')).toEqual(['"Most of the plan is done."']);
	});
	it('never shows parts of sentences', () => {
		const answer =
			'**From a botanical perspective**, thyme is a small shrub that stores its oils in the leaves, which is why it smells even when it is dry.\n\n' +
			'**If you** water it too often, the roots start to rot and the plant loses its leaves within a few weeks, also in summer.';
		expect(cardAnswer([answer], 't')).toEqual({ layout: 'text', titled: true, tint: 't' });
	});
	it('takes the short complete sentence an answer opens with, and no later one', () => {
		expect(points('The capital of Germany is Berlin.')).toEqual(['The capital of Germany is Berlin']);
		expect(points('Rent takes almost half of the budget. It has grown since May. Food comes second.')).toEqual(['Rent takes almost half of the budget']);
	});
	it('is the title alone when the opening cannot stand there, also when a later sentence could', () => {
		const opening = '**From a botanical perspective**, thyme is a small shrub that stores its oils in the leaves, which is why it smells even when it is dry.';
		expect(points(`${opening}\n\nIf you water it too often, the roots rot.`)).toBeUndefined();
		expect(points('It depends on the soil. Sandy soil dries fast.')).toBeUndefined();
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
	it('keeps the title an answer gives itself, but no section of it', () => {
		expect(everyday('Pancakes').heading).toBe('Fluffy pancakes for four');
		expect(everyday('Reset the router').heading).toBeUndefined();
	});
	it.each(EVERYDAY_ANSWERS.map((answer) => [answer.name, answer.markdown] as const))('%s: whole words of the answer without dots', (_, markdown) => {
		const picture = cardAnswer([markdown], 't')!;
		if (!picture.titled) return;
		const source = ` ${letters(plain(markdown.replace(/\n/g, ' ').replace(/[|#]/g, ' ')))} `;
		expect(picture.rows?.length ?? 0).toBeLessThanOrEqual(MOST_POINTS);
		for (const text of [picture.heading ?? '', ...(picture.rows ?? []).flatMap((row) => row.cells)]) {
			expect(source).toContain(` ${letters(text)} `.replace(/^ +$/, ' '));
			expect(text).not.toMatch(/…|\*\*|\]\(/);
		}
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
	it('is the title alone for words without a point, and nothing without an answer', () => {
		expect(cardAnswer(['Berlin weather: '], 't')).toEqual({ layout: 'text', titled: true, tint: 't' });
		expect(cardAnswer([], 't')).toBeUndefined();
	});
});
