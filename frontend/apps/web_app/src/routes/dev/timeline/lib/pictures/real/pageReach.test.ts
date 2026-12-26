// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { measure } from './pageReach';

const WIDTH = 25;
const HEIGHT = 10;
const PAGE = 20;
type Colour = [number, number, number];
const DARK: Colour = [10, 12, 20];

/** A drawing on white with these boxes: from x, from y, to x, to y, colour. */
function drawing(...boxes: [number, number, number, number, Colour][]): number[] {
	const dots = Array<number>(WIDTH * HEIGHT * 4).fill(255);
	for (const [x0, y0, x1, y1, colour] of boxes)
		for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) colour.forEach((value, c) => (dots[(y * WIDTH + x) * 4 + c] = value));
	return dots;
}
const look = (...boxes: Parameters<typeof drawing>) => measure(drawing(...boxes), WIDTH, HEIGHT, PAGE);

describe('measure', () => {
	it('sees a strip at the top and the colour it ends in', () => {
		expect(look([0, 0, PAGE, 3, DARK], [8, 0, 10, 1, [80, 120, 255]])).toEqual({ reach: 0.3, content: 0.3, tooWide: false, colour: 'rgb(10,12,20)' });
	});
	it('sees a page that fills the card', () => {
		expect(look([0, 0, PAGE, HEIGHT, DARK], [2, 1, 12, 10, [200, 40, 40]])).toEqual({ reach: 1, content: 1, tooWide: false });
	});
	it('does not take the ground of a page for something it shows', () => {
		expect(look([0, 0, PAGE, HEIGHT, [250, 249, 246]], [6, 1, 14, 5, DARK])).toEqual({ reach: 1, content: 0.5, tooWide: false });
		expect(look([0, 0, PAGE, HEIGHT, DARK]), 'nothing but its ground').toMatchObject({ reach: 1, content: 0 });
	});
	it('gives words on white no colour below them', () => {
		expect(look([2, 1, 12, 8, DARK])).toEqual({ reach: 0.8, content: 0.8, tooWide: false });
	});
	it('sees what stands out at the side', () => {
		expect(look([0, 0, WIDTH, 3, DARK]).tooWide).toBe(true);
	});
	it('sees an empty page', () => {
		expect(look()).toEqual({ reach: 0, content: 0, tooWide: false });
	});
});
