// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { visibleRows } from './visibleRows';

const list = (above: number, rows = 150) => visibleRows({ rows, step: 160, above, height: 800, reach: 800 });

describe('the drawn rows of a long list', () => {
	it.each([
		['on opening, below the files', -400, { from: 0, to: 8 }],
		['further down', 8000, { from: 45, to: 60 }],
		['at its end', 23_400, { from: 141, to: 150 }],
		['far above the screen', 40_000, { from: 149, to: 150 }],
		['far below the screen', -9000, { from: 0, to: 1 }]
	])('%s', (_where, above, rows) => expect(list(above)).toEqual(rows));
	it('a short list is drawn whole', () => expect(list(0, 3)).toEqual({ from: 0, to: 3 }));
	it('an empty list has no rows', () => expect(list(0, 0)).toEqual({ from: 0, to: 0 }));
});
