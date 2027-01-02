// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { fewer, marked, type Hour } from './yesno';

const day = (good: number[], values = Array.from({ length: 14 }, (_, i) => i)): Hour[] => values.map((v, i) => ({ at: String(i + 6), v, good: good.includes(i) }));

describe('hours of a yes or no', () => {
	it('keeps all that fit, in their order', () => {
		expect(fewer(day([1]), 14)).toEqual(day([1]));
		expect(fewer(day([]), 7).map((h) => h.at)).toEqual(['6', '8', '10', '12', '14', '16', '18']);
	});
	it('never loses the only good hour on the watch', () => {
		for (let good = 0; good < 14; good++) expect(fewer(day([good]), 6).filter((h) => h.good)).toHaveLength(1);
	});
	it('marks the first, the last good and the highest bar', () => {
		expect([...marked(day([2, 3]))]).toEqual([0, 3, 13]);
		expect([...marked(day([], [5, 9, 1]))]).toEqual([0, 1]);
	});
});
