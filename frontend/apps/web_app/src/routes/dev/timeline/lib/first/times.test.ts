// contract-test-file: tooling
/** The first screen against the approved file: the same moments give the same picture. */
import { describe, expect, it } from 'vitest';
import { TIME, answerAt, ideaAt, idleAt, pictureAt, wordsAt } from './times';

const phone = { w: 406, h: 876 };
const slot = { x: 33, y: 143, w: 340, h: 202.5 };

describe('the first screen', () => {
	it('fills the screen until the question is saved, whatever time has passed', () => {
		const full = 'inset(0px 0px 0px 0px round 0px)';
		expect(pictureAt(0, phone.w, phone.h, null).clip).toBe(full);
		expect(pictureAt(9, phone.w, phone.h, null).clip).toBe(full);
		expect(pictureAt(TIME.shrink[0], phone.w, phone.h, slot).clip).toBe(full);
	});

	it('ends exactly on the picture of the card', () => {
		const { clip, world } = pictureAt(TIME.shrink[1], phone.w, phone.h, slot);
		expect(clip).toBe(`inset(143px 33px ${876 - 143 - 202.5}px 33px round 20px)`);
		expect(world).toContain(`scale(${340 / 406})`);
	});

	it('takes the words away first, the tapped question last', () => {
		expect(wordsAt(0)).toEqual({ hello: { opacity: 1, y: -0 }, other: { opacity: 1, y: 0 }, chosen: { opacity: 1, scale: 1 } });
		expect(wordsAt(0.3).hello.opacity).toBe(0);
		expect(wordsAt(0.3).chosen.opacity).toBeCloseTo(0.5);
	});

	it('never shows the answer earlier than 1.9 seconds after the question', () => {
		expect(answerAt(1.9, 0.4)).toBe(0);
		expect(answerAt(2.5, 0.4)).toBeCloseTo(1);
		expect(answerAt(5, Infinity)).toBe(0);
		expect(answerAt(5, 4.7)).toBeCloseTo(0.5);
	});

	it('brings the ideas in one after the other', () => {
		expect(ideaAt(1.1, 0)).toEqual({ opacity: 0, y: 26 });
		expect(ideaAt(1.4, 0).opacity).toBeCloseTo(0.5);
		expect(ideaAt(1.4, 1).opacity).toBeLessThan(0.5);
		expect(ideaAt(1.7, 0)).toEqual({ opacity: 1, y: 0 });
	});

	it('lets the train come back without end, on every width', () => {
		for (const [w, h] of [[406, 876], [1440, 900]]) {
			for (const t of [0, 10, 100, 1000]) {
				const { x } = idleAt(t, w, h).train;
				const right = w / Math.max(h / 876, w / 1640) / 2 + 203;
				expect(x).toBeLessThanOrEqual(right + 20);
				expect(x).toBeGreaterThan(-right - 360);
			}
		}
	});
});
