// contract-test-file: tooling
import { describe, expect, it } from 'vitest';
import { lengths } from './number';

describe('bars of compared numbers', () => {
	it('measures all by the longest', () => {
		expect(lengths([50, 200, 0])).toEqual([25, 100, 0]);
	});
	it('has nothing to draw when all are zero', () => {
		expect(lengths([0, 0])).toEqual([0, 0]);
	});
});
