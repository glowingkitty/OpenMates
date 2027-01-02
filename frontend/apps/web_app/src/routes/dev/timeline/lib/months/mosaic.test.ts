import { expect, it } from 'vitest';
import { mosaic } from './mosaic';

// contract-test: tooling
it('fills the wall of a month without a gap or an overlap for every number of things', () => {
	expect(mosaic(0)).toEqual([]);
	for (let count = 1; count <= 40; count += 1) {
		const tiles = mosaic(count);
		expect(tiles).toHaveLength(Math.min(count, 17));
		const cells = tiles.flatMap((t) =>
			Array.from({ length: t.width * t.height }, (_, i) => `${t.row + Math.floor(i / t.width)}:${t.column + (i % t.width)}`)
		);
		const rows = Math.max(...tiles.map((t) => t.row + t.height - 1));
		expect(new Set(cells).size).toBe(cells.length);
		expect(cells).toHaveLength(rows * 6);
	}
});
