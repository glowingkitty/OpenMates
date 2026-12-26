// contract-test-file: tooling
/** A list on a small card shows whole points where they fit, and at least two. */
import { describe, expect, it } from 'vitest';
import { countSteps, cutText, isLabel, layPoints, layTable, wholeTable } from './fit';

const list = (...texts: string[]) => texts.map((text) => ({ text, width: 75 }));
const LONG = 'A nice long afternoon in which you all look at old pictures together';

describe('layPoints', () => {
	it('shows whole points only when they may not be cut', () => {
		expect(layPoints(list(LONG, LONG), 28, true)).toEqual([]);
		expect(layPoints(list('Rosemary', LONG), 11.2, true).map((p) => p.text)).toEqual(['Rosemary']);
		expect(layPoints(list('Rosemary', 'Thyme', 'Sage'), 17.3, true), 'three names below a title of two lines').toHaveLength(3);
	});
	it('lets points run onto a second line and adds one more while there is room', () => {
		const points = list('Reifen aufpumpen auf 3 bar', 'Bremsbeläge und Licht prüfen', 'Kette ölen');
		expect(layPoints(points, 0)).toEqual(points.map(({ text }, i) => ({ text, count: i < 2 ? 2 : 1 })));
	});
	it('shows two whole points rather than cutting a third one', () => {
		const points = list('The aquarium in the Parque das Nações', 'A beach afternoon in Cascais', LONG);
		expect(layPoints(points, 0).map((p) => p.text)).toEqual(points.slice(0, 2).map((p) => p.text));
	});
	it('shows two points below a heading of two lines, the second one shorter', () => {
		const shown = layPoints(list('The aquarium in the Parque das Nações', 'Dinner near the old harbour'), 19.7);
		expect(shown).toEqual([
			{ text: 'The aquarium in the Parque das Nações', count: 2 },
			{ text: 'Dinner near…', count: 1 }
		]);
	});
	it('gives both points one line when there is no room for more', () => {
		expect(layPoints(list(LONG, LONG), 28).map((p) => p.count)).toEqual([1, 1]);
	});
	it('counts the height a row takes besides its words', () => {
		const points = list('One', 'Two', 'Three', 'Four', 'Five');
		expect(layPoints(points, 0)).toHaveLength(4);
		expect(layPoints(points.map((p) => ({ ...p, extra: 3 })), 0)).toHaveLength(3);
	});
});

describe('cutText', () => {
	it.each(['Wait 30 seconds', 'Lagos and Sagres'])('keeps "%s", which fits', (point) => {
		expect(cutText(point, 72, 1)).toBe(point);
	});
	it.each([
		['Kette reinigen und mit zähem Öl schmieren', 'Kette reinigen'],
		['Alfama and the castle, then dinner', 'Alfama']
	])('leaves out the dots where "%s" ends as a complete thought', (point, short) => {
		expect(cutText(point, 72, 1)).toBe(short);
	});
	it.each([
		['Fonts loaded from another site', 'Fonts loaded…'],
		['Unplug the power cable from the wall', 'Unplug the power…'],
		['Safe to eat if it was cooked through', 'Safe to eat…'],
		['Take the tablets and never drink alcohol', 'Take the tablets…'],
		['Tabletten nehmen und nicht mehr fahren', 'Tabletten nehmen…']
	])('shows with dots that something is missing in "%s"', (point, short) => {
		expect(cutText(point, 72, 1)).toBe(short);
	});
	it('keeps as many whole words as two lines hold', () => {
		expect(cutText('Kette reinigen und mit zähem Öl schmieren, danach abwischen', 72, 2)).toBe('Kette reinigen und mit zähem Öl…');
	});
	it.each(['Schönheitsreparaturenklausel', '§ 7 Schönheitsreparaturen'])('leaves the long word in "%s" to the end of the line', (point) => {
		expect(cutText(point, 68, 1)).toBe(point);
	});
});

describe('layTable', () => {
	const worktops = [
		['', 'Oak', 'Laminate'],
		['Price', 'medium', 'low'],
		['Hot pans', 'no', 'no'],
		['Scratches', 'can be sanded', 'stay'],
		['Care', 'oil twice a year', 'none']
	];
	it('keeps both things of a comparison and at least three facts, in readable letters', () => {
		const table = layTable(worktops);
		expect(table.widths).toHaveLength(3);
		expect(table.size).toBeGreaterThanOrEqual(5);
		expect(table.small).toBeGreaterThanOrEqual(4);
		expect(table.large).toBeGreaterThanOrEqual(table.small);
	});
	it('ends long column names after two lines, between words', () => {
		const { names } = layTable([['Way', 'Own room that nobody else ever uses', 'Per year'], ['Flat', 'no', '1.260 €'], ['Full', 'yes', '2.400 €']]);
		expect(names[1]).toMatch(/^Own room.*…$/);
		expect([names[0], names[2]]).toEqual(['Way', 'Per year']);
	});
	it('fills the width and never more', () => {
		for (const rows of [worktops, [['Category', 'Amount'], ['Rent', '950 €'], ['Food', '420 €']]]) {
			const { widths } = layTable(rows);
			expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(88 - 3.6 * (widths.length - 1), 1);
		}
	});
	it.each([4, 5])('shows all %i short rows: they move closer together, letters stay readable', (count) => {
		const items = [['Red lentils', '800 g'], ['Carrots', '6'], ['Onions', '4'], ['Lemons', '2'], ['Rice', '1 kg']].slice(0, count);
		const table = layTable([['What', 'How much'], ...items]);
		expect([table.small, table.large]).toEqual([count + 1, count + 1]);
		expect(table.size).toBeGreaterThanOrEqual(5.5);
		expect(table.pad).toBeLessThan(2.5);
		expect(table.pad).toBeGreaterThan(0.8);
	});
	it('leaves a table of few rows as it is', () => {
		const table = layTable([['What', 'How much'], ['Red lentils', '800 g'], ['Carrots', '6'], ['Onions', '4']]);
		expect([table.small, table.size, table.pad]).toEqual([4, 7.2, 2.5]);
	});
	it('leaves out rows, not columns, when cells are long', () => {
		const long = layTable([['Way', 'Own room', 'Kitchen table'], ...Array.from({ length: 4 }, () => ['Tagespauschale', 'only with a door', 'every single day'])]);
		expect(long.widths).toHaveLength(3);
		expect(long.small).toBeGreaterThanOrEqual(2);
		expect(long.small).toBeLessThan(5);
	});
	it.each([6, 12, 40])('shows four rows of %i and leaves room for the line that counts the others', (total) => {
		const items = Array.from({ length: 5 }, (_, i) => [`Person ${i}`, 'Berlin', '12 €']);
		const table = layTable([['Name', 'Place', 'Paid'], ...items], total);
		expect([table.small, table.large]).toEqual([5, 5]);
		expect(table.cuts).toBe(0);
	});
	it('never lets a cell take more than two lines', () => {
		const words = 'only with a door that can be closed from the inside and from the outside';
		const table = layTable([['Way', 'Rule', 'Per year'], ...Array.from({ length: 5 }, () => ['Flat', words, '1.260 €'])], 9);
		expect(table.cuts).toBeGreaterThan(0);
		expect(table.large).toBe(5);
		expect(table.small).toBeGreaterThanOrEqual(4);
		expect(table.cells.small[1][1]).toMatch(/^only with .*\p{L}…$/u);
		expect(table.cells.large[1][1].length).toBeGreaterThanOrEqual(table.cells.small[1][1].length);
		expect(table.cells.small[1][2]).toBe('1.260 €');
	});
});

describe('wholeTable', () => {
	const shownCells = (rows: string[][], total?: number) => {
		const table = wholeTable(rows, total);
		const cells = [...table.look.cells.small.slice(0, table.look.small), ...table.look.cells.large.slice(0, table.look.large)].flat();
		return { ...table, cut: cells.filter((cell) => cell.endsWith('…')) };
	};
	it('leaves a table with room as it is', () => {
		const rows = [['Property', 'Oak', 'Stone'], ['Price', '180 €', '320 €'], ['Care', 'Oil twice a year', 'Seal once']];
		expect(wholeTable(rows)).toEqual({ rows: [0, 1, 2], columns: 3, total: 2, look: layTable(rows) });
	});
	it('gives up a column rather than cutting its name or most of its cells', () => {
		const rice = [
			['Type of rice', 'Water per 1 cup of uncooked rice on the stove', 'Notes'],
			...['White rice', 'Brown rice', 'Basmati', 'Jasmine'].map((name) => [name, '2 cups', 'a little less water when the grains were rinsed or soaked before (e.g. for half an hour)'])
		];
		const table = shownCells(rice);
		expect(table.cut).toEqual([]);
		expect(table.columns).toBeLessThan(3);
		expect(table.rows.length).toBeGreaterThan(2);
	});
	it('leaves out a single long row and counts it', () => {
		const table = shownCells([['What', 'How much'], ['Rice', '1 cup'], ['Stock', 'enough to cover the grains by the width of a finger, and a little more towards the end'], ['Salt', '1 pinch']]);
		expect(table).toMatchObject({ rows: [0, 1, 3], columns: 2, total: 3, cut: [] });
		expect(table.look.small).toBe(3);
	});
});

describe('countSteps', () => {
	const step = (text: string) => ({ text, width: 68 });
	it('shows all steps when they fit, and gives up one for the last line only when it must', () => {
		const short = [step('Open it'), step('Wait'), step('Close it')];
		expect(countSteps(short, 3, { small: 12, large: 9 })).toEqual({ small: 3, large: 3, short: false });
		expect(countSteps(short, 6, { small: 12, large: 9 }).large).toBe(3);
		const long = Array.from({ length: 3 }, () => step('Plug it back in and wait a moment'));
		const { small, large } = countSteps(long, 6, { small: 19, large: 14 });
		expect(small).toBe(1);
		expect(large).toBeGreaterThan(small);
		const router = ['Unplug the power cable', 'Wait 30 seconds', 'Plug it back in and wait for the green light'].map((text) => ({ text, width: 68.5 }));
		expect(countSteps(router, 6, { small: 12, large: 9.6 }), 'a third step has room on two lines').toMatchObject({ large: 3, short: true });
	});
});

describe('isLabel', () => {
	it('lets a step keep its number unless its label has one', () => {
		expect(isLabel('steps', ['Thyme', '(Thymus vulgaris)'])).toBe(false);
		expect(isLabel('steps', ['Day 1', 'Alfama and the castle'])).toBe(true);
		expect(isLabel('events', ['Monday', 'Train to Hamburg'])).toBe(true);
		expect(isLabel('steps', ['Rosemary'])).toBe(false);
	});
});
