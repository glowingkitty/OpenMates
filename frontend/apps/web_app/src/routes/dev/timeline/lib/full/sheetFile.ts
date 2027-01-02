/**
 * The page of one table (drawing l66): the grid alone, its name and length in the header. Rows are
 * counted as the app counts them in formulas and in links to cells: the first row below the titles
 * is row 1. Tables with colours or merged cells of their own, and those with earlier versions to go
 * back to, keep today's view.
 */
import { parseSheetEmbedContent, type TableCell } from '@openmates/ui/src/components/embeds/sheets/sheetEmbedContent';
import { columnLettersToIndex, parseNumericText } from '@openmates/ui/src/components/embeds/sheets/sheetFormulaEngine';
import { number, text, type Content } from '../pictures/results/fields';
import type { ResultPage } from './resultPages';
import SheetGrid from './SheetGrid.svelte';
import { S } from './strings';

export interface Sheet {
	titles: string[];
	rows: string[][];
	/** Where the words of a column stand; numbers stand at the right. */
	sides: ('left' | 'center' | 'right')[];
	/** The last row adds up the others. */
	sum: boolean;
}

/** Cells from one corner to the other, counted from 0. */
export interface CellRange {
	top: number;
	bottom: number;
	left: number;
	right: number;
}

const ADDS_UP = /^(?:grand total|sub-?total|total|sum|summe|gesamt|gesamtsumme)\b/i;
const isNumber = (words: string): boolean => parseNumericText(words) !== null;

function addsUp(row: TableCell[]): boolean {
	return row.some((cell) => /^=\s*SUM\s*\(/i.test(cell.formula ?? '')) || ADDS_UP.test(row.find((cell) => cell.content)?.content ?? '');
}

/** "B2" or "A1:C4"; null for anything else. */
export function cellRange(words: string): CellRange | null {
	const ends = words.trim().split(':').map((end) => /^([A-Z]{1,3})([1-9]\d*)$/i.exec(end.trim()));
	const [a, b = a] = ends;
	if (!a || !b || ends.length > 2) return null;
	const columns = [columnLettersToIndex(a[1].toUpperCase()), columnLettersToIndex(b[1].toUpperCase())];
	const rows = [Number(a[2]) - 1, Number(b[2]) - 1];
	return { top: Math.min(...rows), bottom: Math.max(...rows), left: Math.min(...columns), right: Math.max(...columns) };
}

export function sheetPage(content: Content, used: string): ResultPage | null {
	const { title, parsedTable, formatting } = parseSheetEmbedContent(content);
	const { headers, rows } = parsedTable;
	if (!headers.length || !rows.length || formatting || text(content, 'status') === 'processing' || (number(content, 'version_number') ?? 1) > 1) return null;
	const sides = headers.map(({ align }, column) => {
		const filled = rows.map((row) => row[column].content).filter(Boolean);
		return align ?? (filled.length && filled.every(isNumber) ? 'right' : 'left');
	});
	const sheet: Sheet = {
		titles: headers.map((cell) => cell.content),
		rows: rows.map((row) => row.map((cell) => cell.content)),
		sides,
		sum: rows.length > 1 && addsUp(rows[rows.length - 1])
	};
	const name = title || S.tableWithoutName;
	const source = S.rows(rows.length);
	return {
		app: 'sheets',
		picture: { look: 'thing', title: name, detail: source, upright: false },
		plain: true,
		grid: true,
		name,
		title: name,
		source,
		facts: [],
		pen: 'colours',
		download: 'embed-download-button',
		edit: 'sheet-edit-toggle',
		inView: S.sortAndFilter,
		body: SheetGrid,
		content: { sheet },
		used
	};
}
