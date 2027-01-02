import { describe, expect, it } from 'vitest';
import { foldsAway, STRIP_PX } from './strip';

describe('strip with the next plan', () => {
	// contract-test: tooling
	it('stands there while Next is below the view and folds once it is well in view', () => {
		expect(foldsAway(0, 400, false)).toBe(false);
		expect(foldsAway(0.4, 400, false)).toBe(false);
		expect(foldsAway(0.41, 400, false)).toBe(true);
	});

	// contract-test: tooling
	it('is away where the list ends, so a short list shows its own cards', () => {
		expect(foldsAway(0, 0, false)).toBe(true);
		expect(foldsAway(0, 0, true)).toBe(true);
	});

	// contract-test: tooling
	it('never folds and unfolds in turns at one place of the list', () => {
		for (let left = 0; left <= 300; left++) {
			if (!foldsAway(0.2, left, false)) continue;
			// Folded, the list is higher by the strip and has that much less to scroll.
			expect(foldsAway(0.2, Math.max(0, left - STRIP_PX), true), `left ${left}`).toBe(true);
		}
	});
});
