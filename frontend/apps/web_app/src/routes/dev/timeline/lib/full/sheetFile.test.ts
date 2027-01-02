// contract-test-file: tooling
/** The page of one table, and which tables keep today's view. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('./SheetGrid.svelte', () => ({ default: {} }));

const { cellRange, sheetPage } = await import('./sheetFile');
const TABLE = ['| What | Who | € |', '|---|---|---|', '| Train | Sam | 56 |', '| Hotel | Lea | 178 |', '| Sum | | =SUM(C1:C2) |'].join('\n');
const page = (content: Record<string, unknown>) => sheetPage({ title: 'Trip budget', ...content }, '');

describe('the page of a table', () => {
	// contract-test: tooling
	it('names it, counts its rows, works out the sum and puts numbers at the right', () => {
		expect(page({ table: TABLE })).toMatchObject({
			app: 'sheets',
			name: 'Trip budget',
			source: '3 rows',
			content: { sheet: { titles: ['What', 'Who', '€'], rows: [['Train', 'Sam', '56'], ['Hotel', 'Lea', '178'], ['Sum', '', '234']], sides: ['left', 'left', 'right'], sum: true } }
		});
	});

	// contract-test: tooling
	it('calls only a last row that adds up a sum', () => {
		const sum = (last: string) => (page({ table: `| A | B |\n|---|---|\n| Milk | 1 |\n${last}` })?.content.sheet as { sum: boolean }).sum;
		expect(sum('| Total | 1 |')).toBe(true);
		expect(sum('| Summer hat | 9 |')).toBe(false);
	});

	// contract-test: tooling
	it('leaves what only the current view can show to it', () => {
		expect(page({ table: TABLE, version_number: 2 })).toBeNull();
		expect(page({ table: TABLE, status: 'processing' })).toBeNull();
		expect(page({ table: '' })).toBeNull();
	});
});

describe('the cells an answer refers to', () => {
	// contract-test: tooling
	it('are read from one cell or two corners', () => {
		expect(cellRange('B2')).toEqual({ top: 1, bottom: 1, left: 1, right: 1 });
		expect(cellRange('C4:A1')).toEqual({ top: 0, bottom: 3, left: 0, right: 2 });
		expect(cellRange('')).toBeNull();
		expect(cellRange('A0')).toBeNull();
		expect(cellRange('the second row')).toBeNull();
	});
});
