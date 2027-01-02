/**
 * The picture wall of a month (prototype `.mo`): 17 tiles on six columns, the newest one large.
 * A month with fewer finished things gets the largest wall that leaves no gap.
 */
export interface Tile {
	column: number;
	row: number;
	width: number;
	height: number;
}

export const MOST_TILES = 17;

/** Bands of the wall as [column, row, width, height]; A, B and C together are the prototype's wall. */
const BANDS: Record<string, { rows: number; tiles: [number, number, number, number][] }> = {
	A: { rows: 2, tiles: [[1, 0, 3, 2], [4, 0, 1, 1], [5, 0, 1, 1], [6, 0, 1, 1], [4, 1, 1, 1], [5, 1, 1, 1], [6, 1, 1, 1]] },
	B: { rows: 1, tiles: [[1, 0, 1, 1], [2, 0, 1, 1], [3, 0, 1, 1], [4, 0, 3, 1]] },
	C: { rows: 1, tiles: [[1, 0, 1, 1], [2, 0, 1, 1], [3, 0, 1, 1], [4, 0, 1, 1], [5, 0, 1, 1], [6, 0, 1, 1]] },
	'3': { rows: 2, tiles: [[1, 0, 2, 2], [3, 0, 2, 2], [5, 0, 2, 2]] },
	'2': { rows: 2, tiles: [[1, 0, 3, 2], [4, 0, 3, 2]] },
	'1': { rows: 3, tiles: [[1, 0, 6, 3]] }
};

const WALLS = ['', '1', '2', '3', 'B', '23', 'C', 'A', 'BB', '333', 'BC', 'AB', 'CC', 'AC', 'AB3', 'ABB', 'A3C', 'ABC'];

/** Tiles for `count` things, at most 17; empty for none. */
export function mosaic(count: number): Tile[] {
	const out: Tile[] = [];
	let row = 1;
	for (const name of WALLS[Math.min(count, MOST_TILES)]) {
		const band = BANDS[name];
		for (const [column, down, width, height] of band.tiles) out.push({ column, row: row + down, width, height });
		row += band.rows;
	}
	return out;
}
